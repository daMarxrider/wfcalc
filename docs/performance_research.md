# Performance research

Everything found out so far about making the brute force and the riven search faster: papers, other projects, our own ideas, proofs, counterexamples, and what is still open. Measurements of merged work are in [performance.md](performance.md), the proofs of merged work in short form in [formulas.md](formulas.md) section 14. The full proofs and working notes are in the appendices below. The whole brute force written as formulas, with the shortcuts that follow from it, is in [damage-as-formula.md](damage-as-formula.md).

State: 2026-12-24 (main at 45b3277), written down 2026-12-27. The room bound (appendix D): 2026-12-27.

**Contents**

1. [Rules](#1-rules)
2. [Where things stand](#2-where-things-stand)
3. [What is merged](#3-what-is-merged)
4. [Proofs: what holds and what does not](#4-proofs-what-holds-and-what-does-not)
5. [Open leads](#5-open-leads)
6. [Tried or looked at, not used](#6-tried-or-looked-at-not-used)
7. [Benchmarks still to run](#7-benchmarks-still-to-run)
8. [Sources](#8-sources)
9. [Keeping this file up to date](#9-keeping-this-file-up-to-date)

Appendices, in full:

- [A. The run bound's main assumption (A1, A2): proof and counterexamples](#appendix-a-the-run-bounds-main-assumption-a1-a2)
- [B. Bounds from one fight of a run, for the riven picker](#appendix-b-bounds-from-one-fight-of-a-run)
- [C. The group bound, with rivens](#appendix-c-the-group-bound-with-rivens)
- [D. The room bound for mission searches](#appendix-d-the-room-bound-for-mission-searches)
- [E. Report on published work](#appendix-e-report-on-published-work)
- [F. Best first: counts](#appendix-f-best-first-counts)
- [G. Riven picker: working notes](#appendix-g-riven-picker-working-notes)
- [H. Mission searches: working notes](#appendix-h-mission-searches-working-notes)
- [I. Scripts behind appendices A and B](#appendix-i-scripts-behind-appendices-a-and-b)
- [J. The GPU model's fights priced in several passes](#appendix-j-the-gpu-models-fights-priced-in-several-passes)

## 1. Rules

- **Results stay the same or get better, never worse.** The best build beats speed.
- A bound that gives builds up needs a **proof**, a random attack that finds no violation, and a comparison of whole searches with and without it. "Never seen broken" is not a proof: three claims that had passed random tests turned out false when someone tried to prove them (section 4).
- Benchmarks count **CPU time** (user + system, all threads), and GPU busy time for GPU work, never wall time. Clock speed still moves both, so old and new take turns (A B B A, several rounds) and the ratio is reported.
- Counts (priced hits, simulated steps) are fine for choosing between ideas, but they are not times. Where both were recorded, the CPU gain was about as large as the gain in hits or somewhat smaller.
- Words used below: **proven** (follows from the code as read, under the assumptions named), **measured** (checked on samples), **assumed**.

## 2. Where things stand

| Topic | State | Next step |
|---|---|---|
| Run bound (#407) and its repairs (#424, #440, #441) | merged; A1 and A2 proven, a few points open (appendix A) | none needed |
| Best first (#431), check after every kill (#427), simulated run bound (#429) | merged | CPU benchmark |
| Picker fight bounds, claims 1 and 2 (appendix B) | on in the riven picker (#488): picker CPU 0.42x on Soma Prime, 0.78x on Hek, 0.85x on Paris Prime, 0.87x on Nikana Prime | none: the walk and the quick search use them too (performance.md) |
| Group bound, with rivens (appendix C) | for finished sets of mods on main as a cheap ceiling in front of the exact minimum (#507, section 14 there); at the inner nodes of the walk proven with limits, but 0.88x to 1.09x on whole walks: not switched on | the base's arcanes, buffs, shards, Incarnon perks and forms are covered (#512, section 15); final multipliers in section 20, Tau from mods in section 21, one fight of a melee run in section 22, the limits of a group run that spreads nothing in section 23; left: base elements from buffs |
| Room bound for mission searches (appendix D) | on in mission searches (#492), proven given the assumptions listed there; whole small searches 0.63x to 1.04x CPU | none: melee, explosions and swings have no bound |
| Warm threads for the walk (#410) | draft, gain unclear (about 3% in 4 runs that differ by up to 19%) | benchmark; drop it if it does not clearly help |
| Quick search from missing elements (#404) | draft, unfinished; better builds, at most about 1.8x CPU | see the PR |
| Best-case probe (#386) | draft, on hold: its bound is refuted (fights can start up to 10.3% faster in mid-magazine) | close, or replace by claim 3 of appendix B |
| All-rounder early stop (#408) | points 1 and 2 merged (#412); point 3, handing out work in blocks, open | measure |
| Tab memory with many threads (#438) | fix merged (#439); one long search passed in the browser | one more long search, then close |

## 3. What is merged

| What | Where | Gain | Source of the idea |
|---|---|---|---|
| Stop a run of kills once it is too slow to be kept (#351, PR #383) | `src/engine/pruning.ts` | walks 1.35x to 6.6x faster | same principle as adaptive capping (S3, S4), found separately |
| Exact kill moment inside a time step (#352) | `src/engine/damage.ts` `killRoot`, mirrored in `src/web/gpu-search.js` | needed for correct results; costs time | Illinois variant of regula falsi (S2) |
| Halve the interval where interpolation stalls (#420, PR #421) | `killRoot` | bug fix | known weakness of regula falsi; modAB (S15) does the same |
| Fights of a run share their work (#364) | `src/engine/damage.ts` | about 1.25x per evaluation | own |
| Small V8 nursery from 8 threads up (#374, PR #375), less garbage (#376, PR #377) | worker options, `simulate.ts` | about 1.5x on 8 threads; 1.08x on CI | own profile |
| A hopeless run is given up before its first fight (#407, PR #409) | `src/engine/run-bound.ts`, `damage.ts` `pullCeiling` | 2.2x over the 40 requests of the quality gate | weighted limit from Genshin Optimizer (S1); proof our own, with Jensen's inequality |
| Repairs of that bound: health left at the end of a fight (#424, PR #425), ticks by timing class (PR #440), on-kill caps against the build without stacks (#441, PR #442) | same files | correctness | found while writing the proofs |
| Statuses a build never causes cost nothing (PR #415) | `src/engine/simulate.ts` | 1.09x to 1.26x per simulated fight | own profile |
| Stop a slot order that has already lost (#414, PR #416) | `src/engine/bruteforce.ts` `bestOrder` | with #415, small searches 1.1x to 3.1x | adaptive capping (S3, S4) |
| Early stop for dps (#417, PR #422) and for all-rounder sets and the GPU's exact pass (#408, PR #412) | `pruning.ts`, `enemy-set.ts` | see performance.md | adaptive capping (S3, S4) |
| After every kill: can the kills left still fit? A slot order has to beat its own build's best (#427, PR #428) | `damage.ts` `fightRun`, `bruteforce.ts` | 1.19x to 1.39x fewer priced hits on large trees, 1.03x to 1.06x on small ones; the slot order rule 1.03x to 1.09x | early abandoning, UCR suite (S17) |
| Final order: drop slot orders that cannot win before simulating them (#429, PR #430) | simulated re-rank | mostly 1.7x to 3.5x fewer simulated steps; 1.05x with Primary Merciless | own |
| Price the most promising builds first (#431, PR #432) | `bruteforce.ts` | 1.19x to 6.3x fewer priced hits | optimal multi-step nearest neighbour search (S16) |
| Riven picker: useless stats merged, likely best first (#436, PR #437) | `src/engine/riven-picker.ts` | 13% to 39% less picker work | own |
| A fight's steps priced from what the whole fight shares (#498) | `src/engine/step-rates.ts` | walk 0.75x to 0.83x the CPU on three of six weapons, no change on the others | own, from [damage-as-formula.md](damage-as-formula.md) (S2) |
| Crit multiplier under 1 read as 1 in the ceiling, so rivens with negative Critical Damage get the bounds too | `damage.ts` `cappedBuild` | whole riven search 0.93x the CPU on Hek, no gain on three others; walk with such a riven 0.77x to 0.80x | own; proof in appendix B, section 6 |
| Riven picker: a run is given up when its fight with the fewest pulls, or its shortest, cannot kill (#488) | `damage.ts` `oneFightTooLong`, `run-bound.ts` | picker CPU 0.42x to 0.87x | own; proofs in appendix B |
| A simulated kill that repeats an earlier one of its run is stepped once (#509, PR #510) | `src/engine/simulate.ts` `RunFights` | final order 0.15x (Nikana Prime) to 1.01x (Paris Prime) the CPU, whole small searches 0.41x to 1.0x | own; reasoning in formulas.md section 14 |
| Resolving a build repeats less work | `build.ts`, `element-orders.ts`, `damage.ts` `fromFullMagazine` | walk CPU 0.70x to 0.81x, sets 0.95x to 1.00x (noise) | own profile |

## 4. Proofs: what holds and what does not

| Claim | Verdict | Where |
|---|---|---|
| **A1:** the ceiling's hit is at least every step's hit | **Proven** in the per-pull form the bounds use, given A2 | A |
| **A2:** a build at any on-kill stack count is at most the build at the caps | **Was false as the code checked it** (a long fight falls below the stacks it starts with). Repaired in #442, then proven, with one assumed case and two facts about today's data that tests pin | A |
| One maximum over all status ticks of a pull | **False:** ticks of different timing land on different layers. A run of 6.75 s was "proven" to take 10.02 s. Only a pushed build showed it. Repaired in #440, and in the group bound's ceiling in #507 | A, C |
| Run bound, steps 4 to 6 of formulas.md section 14 (pulls of a run, Jensen, kill credit) | **Proven** | A |
| Claim 1: some fight of a run fires at most the mean number of pulls | **Proven** | B |
| Claim 2: some fight of a run lasts at most the mean time | **Prototype refuted** (Heat and Blast ticks counted too low), repaired, then **proven** | B |
| Claim 3: no fight is faster than one from a full magazine | **False in general.** **Proven** up to the end of the first magazine, without Cold: the step-by-step form of A1 it needs (A+, any two states) is proven since 2026-12-27. Built on `research/picker-bounds-2`, not used: 0.98 of the picker's CPU at best | B, sections 7 and 13 |
| One fight has both at most `a` times the mean pulls and at most `a / (a - 1)` times the mean seconds | **Proven**; refused no run that claims 1 and 2 had not refused. Built on `research/picker-bounds-2`, not used | B, section 12 |
| Group bound: no build below a node of the walk can be fast enough | **Proven** with the limits in its section 10 | C |
| The same with a riven in the build, and over whole groups of rivens | **Proven** with the limits in its section 13.10; no gain in the picker | C |
| Room bound for mission searches | **Proven**, given A1 to A7 of appendix D (A2 has one assumed case, rounding is not analysed). The Blast step was false (up to 13.3x) and is repaired; the Gas cloud is proven since 2026-12-27; every deliberate break is caught by a test or by the random attack | D, H |
| Rule R: in the GPU model a buff that only raises the damage, up all the time, limits every state with less of it | **Proven** in exact arithmetic under H1 to H5; the margin for single precision is measured, not proven | J |
| Rule S: with Plated Round over the whole magazine the later passes are the first one | **Proven** | J |
| Rule T: a blend of two fights reaches a score only if one of them does, and the plain one a score that can be worked out | **Proven** (two lines of algebra) | J |
| "More of a stat never hurts" | **False or unproven for every stat**, so bounds on subtrees from the literature do not carry over as they are | formulas.md section 14 |

## 5. Open leads

Most promising first within each group. Nothing here is in the project.

**Riven search.** The picker is its largest part (29% to 40% of the time).

- Fights by length: the i-th shortest fight of a run lasts at most S / (K - i + 1). Twice as tight on Soma Prime, no proof, and the question costs as much as it saves (appendix C, 13.9).
- Set the picker's bar by sets of positives (eighth best set) instead of the 128th best riven: 19.8 to 15.4 s on Hek, 57.5 to 55.5 s on Soma Prime in one rough count. Whether the rows the browser shows allow it is not checked.
- Leaving out stats that are "usually useless" would change results. Counted, dead in 273 random builds: Status Damage 75, Status Duration 53, Status Chance 19, Ammo Efficiency 11, Magazine 7, Reload 6; never dead on Hek, Soma, Nikana or Paris. Recommendation: don't.

**Mission searches.** They have no pruning at all on main. The bound of appendix D, counted again after its repairs (2026-12-27): 74% to 91% of the builds given up and 4.4x to 6.9x less CPU on trees with three mods pinned (Hek, Soma Prime, Baza Prime), the same builds kept; 43,051 of 44,157 on the whole Soma Prime tree in 22 s. Nothing for melee (Nikana Prime: 0 given up).

- Knot runs of a room could share the hits of their steps: exact, needs no bound (appendix H).
- The simulated final order of a mission is not pruned; little expected.

**Walk and estimate.**

- A run bound that knows every target starts without statuses. Today's bound reaches 0.19 to 0.57 of the true time (median), the idealised one 0.42 to 0.67; it would refuse 17% to 64% of the runs now given up part-way. No proof, and only worth it at about 6 hits a build instead of 19 (appendix E, candidate 4).
- Hand work out in blocks from a shared counter instead of fixed shares (#408 point 3), for CPUs with fast and slow cores.
- Resolving builds is still 43% of the walk's CPU on Hek and Nikana Prime after the repeated work in `resolveBuild` was removed (walks 0.70x to 0.81x, performance.md). What is left is spread out: collecting the effects 11% to 14%, the damage 6%, gathering the sources 6%, no other step above 5%. On Hek the on-kill caps (`atFullStacks`) are half of the resolving. A priced order is resolved twice, once for its place in the block and once for its price; keeping the first result gave no gain (section 6).

**Simulation.** Steps that end on events (magazine empty, reload over, tick) instead of about 20,000 fixed steps a run. Hek fires 51 pulls in 25,000 steps. It would change numbers slightly, so it is a decision, not just an optimisation (appendix E, candidate 6).

**Model oddities found on the way.** Fixing them changes scores, so they are separate decisions: Blast is carried past a kill across the reload (`SteadyFight.blastBy`), a burn can end a fight before one trigger pull (`diesAt`), and `rivenClass` gives arch-melee the rifle's riven table.

## 6. Tried or looked at, not used

More attempts with numbers are in performance.md, "Attempts".

| Idea | Source | Why not |
|---|---|---|
| Subtree pruning from the best value per stat; branch and bound | S1, S12 | needs stats that only ever help. Below the real best on Hek in 25% to 55% of subtrees |
| Coarse time steps first, exact simulation for the rest | S5, S6, S7 | usually within 0.2% at 4x steps, but up to 4% off when a kill falls near a reload (13.6% at 8x). No safe margin |
| One walk over mods and rivens together | own | 1,500 to 4,000 CPU hours projected per weapon |
| Fast inverse square root | S8 | one square root in the damage math, its whole function is about 1% of the time |
| Fast approximate exponential | S9 | approximate; no profile shows `Math.exp` as a large cost |
| Other root finders: ITP, Anderson-Björck, modAB | S10, S11, S15 | `killRoot` is 2% to 3% of a small search. Two Anderson-Björck and secant versions gave some wrong answers; modAB needed 3.96 tries instead of 4.00. ITP was not tested |
| Bisecting the kill time after 3 tries | own | no closer to the simulation: 29 builds better, 29 worse |
| Combinations in Gray code order | S13 | only saves setting up a build, 0.035 of 1.2 ms |
| Constant-time sliding windows (DABA) | S14 | `Window` in `simulate.ts` already does constant work per step |
| Guessing the final score bar in advance | S18 | a guess that is too high forces a rerun; best first gets within 1% to 5% of a perfect bar |
| Threshold algorithm, NRA | S22 | needs a score that rises with every attribute |
| A* over subtrees | S23 | needs the group bound, which reaches only about half the truth |
| Successive halving, racing | S24 | no exact guarantee |
| Ranking and selection, common random numbers, statistical culling | S25, S26, S27 | made for noisy simulations; ours gives the same number every time |
| Affine arithmetic for the group bound | S28 | the slack is already in the bound on one finished build |
| Dominance, grouping equal items | S29, S30 | 0 to 2 mods a weapon |
| The first fight of a run as a floor for the others (claim 3, restricted) | own, appendix B section 13 | proven; 5% to 34% fewer picker hits but 0.98 of the CPU at best, for about 150 lines. Branch `research/picker-bounds-2` |
| One fight within both limits (pair of Markov bounds) | own, appendix B section 12 | proven; refused nothing that claims 1 and 2 had let through, costs a hit a run |
| Tick-capped run bound | own | 1.24x on Nikana Prime, 1.00x to 1.06x elsewhere |
| Splitting claim 1 or 2 into several segments (`pJ`, `tN`) | own | about 2% of what is left, for more hits per question |
| Mission bound for explosions and swings; status ramp by pulls | own | sound as far as checked, but dropped almost nothing |
| Keeping a block's resolved builds from the bound to the price | own | 1.08x to 1.13x the CPU, 3.8 KB a build: few orders are ever priced (performance.md) |
| Sharing on-kill stack counts between the enemies of a set | own | 8% to 16% fewer resolves, but 2% of the CPU (performance.md) |
| Less garbage on the hot path (18.6 KB a priced hit) | appendix E, candidate 5 | collecting it is 5% to 7% of the CPU on one thread, 13% with the small nursery that 8 threads get (performance.md) |
| Memo tables for `hitProfile` and `procRates` | own | the lookup costs as much as the work |

## 7. Benchmarks still to run

Counts exist for all of these, CPU times do not. Use `perf stat` (task-clock, instructions) or `process.cpuUsage()`, old and new in turns.

1. Whole riven searches with the picker fight bounds on and off, in turns and several times (done once each: performance.md).
2. #410, warm threads, on top of current main: ttk, dps, mission, riven search.
3. Best first (#432) and the simulated run bound (#430), before and after.
4. The riven picker (#437) on Hek, Soma Prime, a melee weapon and a bow.
5. A riven search with and without the group bound (Hek and Soma Prime, pool 11).
6. Mission rooms with an explosion: they cost about 1.5x the CPU since #426; look at `diesAt`, `shootBurning` and `explode` in `room.ts`.

## 8. Sources

"Read" says how much was looked at. A source marked *summary* or *abstract* has to be read properly before anything is built on it.

| Key | Source | Read |
|---|---|---|
| S1 | frzyc and contributors, *Genshin Optimizer*, [`linearUB.ts`](https://github.com/frzyc/genshin-optimizer/blob/master/libs/gi/solver/src/GOSolver/BNBSplitWorker/linearUB.ts) | code |
| S2 | M. Dowell, P. Jarratt, "A modified regula falsi method for computing the root of an equation", BIT 11 (1971), 168-174. <https://doi.org/10.1007/BF01934364>, [PDF](https://personal.math.ubc.ca/~loew/mech2/Dowell+Jarratt.pdf) | full |
| S3 | F. Hutter, H. Hoos, K. Leyton-Brown, T. Stützle, "ParamILS: An Automatic Algorithm Configuration Framework", JAIR (2009). <https://arxiv.org/abs/1401.3492> | summary |
| S4 | SMAC3 documentation, [Adaptive Capping](https://automl.github.io/SMAC3/latest/advanced_usage/13_adaptive_capping/) | full page |
| S5 | R. Poiani, A. M. Metelli, M. Restelli, "Multi-Fidelity Best-Arm Identification", NeurIPS 2022. [Link](https://papers.nips.cc/paper_files/paper/2022/hash/71c31ebf577ffdad5f4a74156daad518-Abstract-Conference.html) | summary |
| S6 | "Optimal Multi-Fidelity Best-Arm Identification", NeurIPS 2024. <https://arxiv.org/abs/2406.03033> | summary |
| S7 | Wikipedia, [Richardson extrapolation](https://en.wikipedia.org/wiki/Richardson_extrapolation) | summary |
| S8 | Wikipedia, [Fast inverse square root](https://en.wikipedia.org/wiki/Fast_inverse_square_root) | summary |
| S9 | N. Schraudolph, "A Fast, Compact Approximation of the Exponential Function" (1999). [PDF](https://nic.schraudolph.org/pubs/Schraudolph99.pdf) | summary |
| S10 | I. F. D. Oliveira, R. H. C. Takahashi, "An Enhancement of the Bisection Method Average Performance Preserving Minmax Optimality", ACM TOMS 47 (2020). <https://doi.org/10.1145/3423597> | through [Wikipedia](https://en.wikipedia.org/wiki/ITP_method), not the paper |
| S11 | N. Anderson, Å. Björck, "A new high order method of regula falsi type for computing a root of an equation", BIT 13 (1973), 253-264. <https://doi.org/10.1007/BF01951936> | summary |
| S12 | P. Somol, P. Pudil, J. Kittler, "Fast Branch & Bound Algorithms for Optimal Feature Selection" (2004). [Link](https://ieeexplore.ieee.org/abstract/document/1300560) | summary |
| S13 | X. He, M. A. Little, "Combination generators with optimal cache utilization and communication free parallel execution" (2025). <https://arxiv.org/abs/2507.03980> | abstract |
| S14 | K. Tangwongsan, M. Hirzel, S. Schneider, "Low-Latency Sliding-Window Aggregation in Worst-Case Constant Time", DEBS 2017. <https://doi.org/10.1145/3093742.3093925> | summary |
| S15 | N. Ganchovski, O. Smith, C. Rackauckas and a fourth author, "Improvements to the Modified Anderson–Björck (modAB) Root-Finding Algorithm", Algorithms 19 (2026), 332. <https://doi.org/10.3390/a19050332> | full, without the last benchmark rows |
| S16 | T. Seidl, H.-P. Kriegel, "Optimal Multi-Step k-Nearest Neighbor Search", SIGMOD 1998. <https://doi.org/10.1145/276304.276319> | sections 1, 4.1, 4.2, results of 5 |
| S17 | T. Rakthanmanon et al., "Searching and Mining Trillions of Time Series Subsequences under Dynamic Time Warping" (UCR suite), KDD 2012. <https://doi.org/10.1145/2339530.2339576> | section 4, 5.3.1 |
| S18 | A. Mallia, M. Siedlaczek, M. Sun, T. Suel, "A Comparison of Top-k Threshold Estimation Techniques for Disjunctive Query Processing", CIKM 2020. <https://doi.org/10.1145/3340531.3412080> | all but parts of section 3 |
| S19 | V8 blog, [The story of a V8 performance cliff in React](https://v8.dev/blog/react-cliff) (2019) | full page |
| S20 | V8 blog, [Turbocharging V8 with mutable heap numbers](https://v8.dev/blog/mutable-heap-number) (2025) | full page |
| S21 | A. Buss, A. Al Rowaei, "A Comparison of the Accuracy of Discrete Event and Discrete Time", Winter Simulation Conference 2010. [PDF](https://www.informs-sim.org/wsc10papers/135.pdf) | abstract, sections 1, 2, conclusions |
| S22 | R. Fagin, A. Lotem, M. Naor, "Optimal Aggregation Algorithms for Middleware", PODS 2001. <https://arxiv.org/abs/cs/0204046> | abstract, section 1 |
| S23 | R. Dechter, J. Pearl, "Generalized Best-First Search Strategies and the Optimality of A*", JACM 32 (1985), 505-536. [PDF](https://ics.uci.edu/~dechter/publications/r0.pdf) | abstract, statement of theorem 8 |
| S24 | K. Jamieson, A. Talwalkar, "Non-stochastic Best Arm Identification and Hyperparameter Optimization", AISTATS 2016. <https://arxiv.org/abs/1502.07943> | sections 1 to 3 |
| S25 | L. J. Hong, W. Fan, J. Luo, "Review on Ranking and Selection: A New Perspective" (2021). <https://arxiv.org/abs/2008.00249> | abstract |
| S26 | SimulationCraft wiki, [ProfileSet](https://github.com/simulationcraft/simc/wiki/ProfileSet) | full page |
| S27 | SimulationCraft, [pull request 10597](https://github.com/simulationcraft/simc/pull/10597), profileset culling | full thread |
| S28 | L. H. de Figueiredo, J. Stolfi, "Affine Arithmetic: Concepts and Applications", SCAN 2002. [Slides](https://lhf.impa.br/ftp/oral/aa.pdf) | first half of the slides, not the paper |
| S29 | DeepWiki on DIM, [Loadout Optimizer](https://deepwiki.com/DestinyItemManager/DIM/3.2-loadout-optimizer) | summary page, not the code |
| S30 | DeepWiki on hsr-optimizer, [Optimization Engine](https://deepwiki.com/fribbels/hsr-optimizer/4-optimization-engine) | summary page, not the code |

## 9. Keeping this file up to date

- Add a source when it is first considered, with how much of it was read.
- When an idea ships, move it to section 3 with its PR. When it fails, move it to section 6 with the reason.
- When a claim is proven, repaired or refuted, change its row in section 4 first, then the appendix.
- The appendices are the documents as they were written. A path such as `docs/a1-proof.md`, `docs/picker-fight-bounds.md`, `docs/group-bound.md` or `docs/room-bound.md` in them means appendix A, B, C or D. The code they name that is not on main is on the branches `research/a1-proof`, `perf/picker-fight-bounds`, `research/group-bound-riven` and `research/room-bound`. The scripts and logs are only in local notes, except those in appendix I. The branches were pushed with new commit ids and the same content: 5362662 is now c4125eb, 3854df1 is e3326b9, a8376ce is 5be51f7, bdc4f1f is 880a6e5, 798cc81 is af76eef, 5e5a053 is d571515.

---

## Appendix A. The run bound's main assumption (A1, A2)

Written 2026-12-24. "This branch" is `research/a1-proof`. Its two repairs are on main since #440 and #442.

### A1, "the ceiling's hit is at least every step's hit": proof, and one counterexample beside it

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

#### The claim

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

#### What is excluded, and where the code says so

`pullCeiling` returns null, and nothing is claimed, for: damage attenuation (`resolveAttenuation`), a bonus for not critting at
the on-kill caps (`build.nonCritBonus !== 0`), a crit multiplier under 1 in a run with on-kill stacks (`onlyAdds`; without
them it is read as 1, appendix B section 6), and on-kill stacks
that change anything but the fields of `RAISED_BY_STACKS` upwards, at the caps against the start of the run and against no stacks
(`atFullStacks`), Secondary Enervate when the stacks move the multishot (`enervated`), and a Gas proc that only a crit causes
(`dilutesGasCrits`).

#### Lemmas (all read from the code; file and function named)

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

#### A2: the build at any stack count is at most the build at the caps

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
trigger), `projectileSpeed`, `beamRange`, `initialCombo` (no `bonus(...)` of the resolve reads them; on the ability combo weapons,
Whipclaw and its like, `initialComboOf` raises the combo multiplier with it, #451). So each of these pools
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

#### Proof of A1

(a) is L5. (b) and (c) are L6, with the state of L4. Every factor a step reads is at most the ceiling's, each formula rises
in each factor, and the firing fields (`fireRate`, `magazineSize`, `reloadTime`, `spoolSeconds`, `ammo.cost`) are equal, so
`sustainedPulls` is the same number on both sides. The options a step adds to the hit (`at`, `span`, `firing`, `beam`,
`coldBonus`, `steadyStatus`) are all accounted for above; `targets`, `mission`, `simulate`, `kills` do not enter `layerDps`.
Given A2 and D1. ∎

#### From A1 to a pull's worth (formulas.md section 14, steps 2 and 3)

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

#### Counterexample (code on main, 0abd43f)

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

#### The repair (this branch)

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

#### Main against this branch

`git diff research/room-bound main -- src/engine`: `pullCeiling`, `withStatusCaps`, `atFullStacks`, `FIXED_BY_STACKS`,
`RAISED_BY_STACKS`, `sameShares`, `sameProcs` and all of dot.ts and hit.ts are identical. Main lacks the room bound
(`mostPerPull`, `weigh`, `steadyRoomCeiling`, `spreadCeilings`, room-bound.ts) and `pullCeiling` does not return `pulls`
there. Main has one thing more: `multishotLocked` (build.ts, Acuity mods), which keeps multishot at the weapon's own; it
only removes a way for stacks to raise multishot. The counterexample was run on main's tree as well (0abd43f): same numbers.

#### Steps 4 to 6 of formulas.md section 14 (second pass)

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

#### Left open

- A2: the one assumed case of S4 (a status chance of 0 without stacks and above 0 with them) gets no bound since 2026-12-27 (`onlyAdds`, damage.ts). F1 and F2 are facts about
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

---

## Appendix B. Bounds from one fight of a run

Written 2026-12-24. Claims 1 and 2 are on by default in the riven picker since #488. Both conditions at the end of section 11 are met since #440 and #442: appendix A proves A2 between the ends, and the ceiling claims nothing for a Gas proc that needs a crit.

### Bounds from one fight of a run: proofs, repairs and counterexamples

Status 2026-12-24. What is built, and what has to hold before it is switched on, is in section 11. The rest settles three open claims about the steady estimate's run of
kills (`fightRun`, `SteadyFight` in `src/engine/damage.ts`), which would let a run be given up earlier than the bound
of section 14 of `formulas.md` ("A run that cannot be fast enough", #407) does. Code references are to main at
0abd43f. The scripts behind every measured number are in `docs/picker-fight-bounds/`.

#### Verdicts

| Claim | Verdict |
|---|---|
| 1, by pulls (`p1`) | **Proven** under assumptions A and B below, with one side condition (R). No margin of half a step is needed for `p1`; it is needed, and proven, only for the split into several parts (`p2`..`p4`), which measured no gain. |
| 2, by time (`t1`, `tN`) | **Refuted as prototyped, repaired, then proven** under A, B and R. The prototype counts Heat and Blast ticks too low: a run was refused at 1.02 times the seconds it really takes (two counterexamples below). With the two tick counts repaired the rest of the claim holds, including "pulls as late as possible". |
| Crit multiplier under 1 set to 1 in the ceiling | **Proven** from the crit formula (`hit.ts`), given A for the build with the multiplier at 1. A bonus for not critting stays excluded. |
| 3, "no fight is faster than one from a full magazine" | **Refuted in general** (Kuva Bramma and every weapon tried: fights that outlast their first magazine start up to 3.7% faster elsewhere in the cycle in this sample, 10.3% in #386). **Proven in the restricted form** the prototype actually implements: up to the end of the full-magazine fight's first magazine, no fight of the run is ahead of it. Needs A in a two-state form (A+), B, and no Cold procs. The condition on the reload (none, or at least 0.5 s) is **not needed**. |
| 3 as built (section 13): the fight at the on-kill caps from a full magazine as a floor | **Proven** (A+ proven from the code). Not used: 5% to 34% fewer picker hits, but 0.98 of the CPU on Hek and Nikana Prime and no clear gain on Soma Prime and Paris Prime (warm-up, 8 runs in turns). Code on `research/picker-bounds-2`. |
| One fight within both limits (section 4 b, section 12) | **Proven.** Not used: no run refused on four picker requests, 0.1% to 1.9% more hits. Code on `research/picker-bounds-2`. |
| Question 4 (not asked for; a note) | Not shown to fail in 4,836 runs. The summed-DoT maximum can be exceeded for single pulls; why whole fights still hold is argued, not proven. |

Proven means: follows from the code as read, given the assumptions named. Measured means: checked on runs, no proof.

#### 1. What a fight computes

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

`t_48`, the time after 48 steps, is 262.3 s without a Heat chain, 246.8 s with one at `d = 1`, and above 173.35 s
for any `d` between 0.1 and 60: the lowest found by a scan in steps of 1e-5 is 173.3575 s just above `d = 2.25`, where a Heat break
lands right behind a grid point (measured, not a proof: the function jumps).

#### 2. Assumptions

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

#### 3. Lemmas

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

#### 4. Claim 1: the fight with the fewest pulls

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

#### 5. Claim 2: the shortest fight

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

#### 6. A crit multiplier under 1, set to 1 in the ceiling

**Claim.** For a build with `critMultiplier < 1` and no bonus for not critting, the ceiling of the same build with
the multiplier at 1 is at least every step's hit.

**Proof.** In the steady estimate the multiplier is read in one place, `hit.ts` `profileOf`: `perTier` is
`critDamage - 1`, or `2 x critDamage - 1` on a crit headshot, and both crit averages are
`critTierAverage(chance, tierBonus, perTier)`, a sum of terms `max(0, 1 + t x perTier)` with weights that are not
negative. So at a fixed crit chance the average crit and the crit of a crit-only proc do not fall when the multiplier
rises. A step prices `m + cold_i` at its own crit chance; that is at most the same step with `max(1, m) + cold_i`,
which is a step of the build with the multiplier at 1, and A holds for that build. ∎

**As built** (`cappedBuild`, 2026-12-28). The ceiling is that of `{ ...build, critMultiplier: 1 }`. Nothing else reads the
multiplier: the proc rates, the status windows, the trigger and the time grid are the same for the build and its copy, so both
walk the same steps. It is used only without on-kill stacks. With them `onlyAdds` still refuses a run whose crits are under 1x
at no stacks: the damage would be bounded, but a run could kill at none and never at some (appendix D, A3), which
`killsAtAnyStacks` and the room rely on. Without stacks `killsAtAnyStacks` prices the build itself, so nothing new is asked of it.

Attacked with random builds at multipliers from 0 to 1 (rivens and numbers set by hand; Overguard, Puncture, Cold, Gas,
headshots, stack mode "max"): no run faster than its bound (the closest at 0.9988 of it), none given up at a limit it fits
in about 159,000 checks, no room above its bound. Without the clamp the same attack finds 397 runs faster than their bound.

A crit headshot at a multiplier between 0.5 and 1 deals more than a plain hit, which is why "a crit under 1 deals
less" is not the argument. The bonus for not critting must stay excluded: with it more crit chance can lower the hit.

#### 7. Claim 3: the fight from a full magazine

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

#### 8. Question 4 (the summed DoT in `fewestPulls`), a note only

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

#### 9. For whoever builds this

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

#### 10. What was run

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
| `t48.mjs` | the time after 48 steps | 262.3 s, 246.8 s, above 173.35 s |

Not run: the test suite, the picker itself, any benchmark. The savings of the repaired claim 2 on the picker cases
were not measured again; those cases have no Heat or Blast build, so the repair should leave them as they are.

#### 11. What is built

Behind `fightBounds` (`RivenPickerRequest`, `ScorerTarget`, `HitOptions`), **off by default**. With it on, the kept rows and
their scores are the same and fewer hits are priced.

- **Claims 1 and 2**, `p1` and `t1` (`oneFightTooLong` in `damage.ts`, `cannotKill` and `tickSecondsBy` in `run-bound.ts`): one hit
  each, asked before the first fight once the bound of #407 has said nothing. After a kill the same two ceilings answer
  again for free, unless the kills left have more pulls or seconds each than the ceiling was asked for (section 9, 5).
  Every status counts on the layer where it weighs most (a sum of maxima over the statuses, L3), so the hole of
  #407's one maximum over the summed ticks (question 4, refuted in `docs/a1-proof.md`) is not in here.
  Heat's tick-seconds are the closed form of L4, Blast's four times the integral. The kill's tolerance is one number,
  4e-6 of the longest step (`killSlack`), added to the seconds, the pulls and the tick-seconds. R is `GRID_SECONDS` = 173:
  the time after 48 steps was above 173.35 s for every duration factor scanned (section 1).
- **`tN` is not built.** With 2 segments the hits of four recorded picker requests moved by +6,006 (hek), -3,724
  (melee), -21,948 (bow) and -1,229 (soma) against `p1` and `t1`, some 2% of what is left, for a second copy of the fight's grid.
- The crit clamp of section 6 is not built: those builds still get no answer.

Before it is switched on:

1. A for claims 1 and 2 is proven in `docs/a1-proof.md`, given that no build of a run is stronger than the one at its on-kill
   caps (B here, A2 there). B is checked at both ends of the stacks (`atFullStacks`), not in between.
2. No forced Gas proc may need a crit (D1 there). In today's data the only forced proc of a mod or an arcane is Hunter
   Munitions' Slash; a data update could change that.

#### 12. One fight within both limits (2026-12-27)

**Statement.** Let `a > 1`, `b = a / (a - 1)` (so `1 / a + 1 / b = 1`), `K` kills and `S` seconds left of a run, from any
phase, `n = P_0(S) / K`. Let `T = min(S, b S / K) + tol`, `m = a n + fr x tol`, `c(T, m)` the ceiling of a fight of at most
`T` seconds and `m` pulls (`pullCeiling(input, capped, T, m)`), and `p = min(m, P_0(T) + fr x tol)`. If for some weights

    p x dir_w(c(T, m)) + sum_e TS_e x max(w_sh a_e, w_hp b_e) < cost(w) - undone(w),
    TS_e = min(p x ticks, the tick-seconds of L4 for T) + p x tol   (Heat: p x T in place of p x ticks),

then the `K` kills do not fit in `S` seconds.

**Proof.** Let `p_j` be the pulls fight `j` fires and `T_j` its seconds. The `p_j` sum to at most `P_0(S)` (L2, from any
phase by L1) and the `T_j` to at most `S`. If `A` fights have `p_j > a n`, then `A x a n < sum p_j <= K n`, so `A < K / a`
(with `n = 0` no fight fires and `A = 0`). In the same way fewer than `K / b` fights have `T_j > b S / K`. Together that is
fewer than `K (1 / a + 1 / b) = K` fights, so one fight `j` has `p_j <= a n` and `T_j <= b S / K`; it also lasts at most `S`
and fires at most `P_0(T_j)` (L1). Its steps book at most `fr x tol` more pulls than it fired (L5). Each of its windows
holds at most `min(m, P_0(min(life, T)))` pulls: the first part is the argument of claim 1, the second that of claim 2,
and `withStatusCaps(build, T, m)` counts exactly that minimum. So by A every step's hit is at most that of `c(T, m)`, and
L3 with the tick-seconds of L4 (both of its bounds hold at once) gives the left side. R is `T + idle < t_48`, as for
claim 2. Claim 1 is `a = 1` with `T = S`, claim 2 is `a -> infinity`. ∎

**After a kill** the claim holds for the kills and seconds left as its own instance. The ceiling asked before answers
again when neither `T` nor `m` rose (every window count of `withStatusCaps` rises with both).

**Built on the branch `research/picker-bounds-2` only, not in main:** `fightWithBoth` in `oneFightTooLong` (`damage.ts`), behind
`fightBounds: { pair: a }`, one more hit a run, asked after claims 1 and 2. A factor of 1 or less asks nothing.

**Measured: no gain.** Asked without acting on the answer for every run of the four recorded picker requests that
claims 1, 2 and #407 had not refused before its first fight (old order of work, first round), with `a` = 1.1, 1.25, 1.5,
2, 3, 5 and 10, each with its own ceiling and again with the ceiling of #407, which costs no hit:

| Request | Runs asked | Refused by any `a`, own ceiling | By any `a`, #407's ceiling |
|---|---:|---:|---:|
| Hek | 11,881 | 0 | 0 |
| Soma Prime | 8,947 | 0 | 0 |
| Nikana Prime | 929 | 0 | 0 |
| Paris Prime | 4,527 | 0 | 0 |

Switched on with `a = 2` in the picker requests of a whole riven search (shortlist mode, then all rows), priced hits
against claims 1 and 2 alone: Hek 361,157 to 365,119 and 638,549 to 650,793, Soma Prime 486,946 to 494,517 and 790,285 to
802,355, Nikana Prime 76,963 to 77,070 and 158,146 to 158,849, Paris Prime 175,901 to 176,034 and 259,802 to 260,432.
Same rows everywhere, and every run pays its hit for nothing, after a kill too.

A search over 12,000 hand-made runs (15 builds chosen for Heat and ticks, four enemies, limits of 0.5 to 0.9 of the
run's seconds, five factors) found three where the pair saved anything, all the same run: Paris Prime with Hunter
Munitions against a level 20 Charger, 10 kills, 4 hits instead of 16. It is in the tests.

Why: the pair only wins where claim 1 is loose and claim 2 is too. Claim 1 is loose only in its Heat (counted for the
whole run) and in ticks it never cuts; claim 2 is loose where reloads make the mean pulls far fewer than a full
magazine fires. Both at once needs a Heat or tick-heavy build on a weapon that mostly reloads, with many kills, and the
four requests hold none that the two claims had not already refused.

**The general form** was tried too: with marks `g_0 = 0 < g_1 < ... < g_m = S`, a fight of `(g_(i-1), g_i]` seconds needs
at least `q_i` pulls (the fewest for which the inequality above fails at `T = g_i`), and the run fits only if some mix
of these cells has at most the mean pulls and the mean seconds (the mean point lies above the lower convex hull of the
corners `(q_i, g_(i-1))`). Every pair `(a, b)` is one line through that hull. With 11 marks and #407's ceiling it refused
44 runs on Hek, 416 on Soma Prime, none on Nikana Prime and 2 on Paris Prime (0.1% to 2.4% of the picker's hits), for
about 330 evaluations of `cannotKill` a run, which is more than it saves; with a ceiling of its own at every mark 65,
796, 0 and 249 runs for twelve hits a run. Not built.

#### 13. Claim 3, proven and built: the fight at the caps from a full magazine as a floor (2026-12-27)

Section 7 proves the restricted claim given A+. This section proves A+ from the code, settles the points section 7
left to the builder, and says what is built.

**A+ (two steps of one grid step).** Let two steps be priced over the same `[a, a + e]` inside a grid step (same `at`,
`span`, `beam`): step `F` on a build `B_F` that passes `cappedBuild` and has no Cold procs, step `X` on a build `B_X`
that has `B_F`'s fields of `FIXED_BY_STACKS`, shares and procs, and at most its fields of `RAISED_BY_STACKS` and its
`projectileTotal` (A2). Let every count `X` reads from the trigger be at most `F`'s: the firing share, each status
window (`pulledWithin`), each tick window (`firedWithin` with `half`), and for Heat the window and all pulls so far at
the midpoint. Then each of `X`'s four layer rates (`overguard`, `shield`, `health`, `bypass`) is at most `F`'s.

**Proof.** Function by function, in the order `hitOnce` calls them; every lemma named is one of appendix A, and each of
them is a statement about a formula rising in its inputs, not about the ceiling.

1. `withSteadyCrit`: the proc rates rise with status chance, crit chance and multishot (L3), Puncture and Tau are
   `min(cap, rate x window)`, so the raised crit chance and status chance of `X` are at most `F`'s. Cold: `F` has no Cold
   procs, and `X`'s Cold rate is at most `F`'s (L3; Cryogenic's Cold is a multiple of the Puncture rate), so it has
   none either, and both crit multipliers are the builds' own. On Overguard both use their own build unraised.
2. `steadyStatusDebuffs` on the raised builds: Viral, Magnetic and Corrosive are `min(cap, rate x window)` with the
   same floors; the Heat strip is `ramp(at) x (1 - exp(-rate x window))` with the same ramp, since `at` is the same.
3. Direct damage (`typeDamage`, `shotDamage`, `procDamage`): L5, with L1 for the crit average. `X`'s crit multiplier
   may be under 1 as long as `F`'s is not (L1). Times `firing x beam`, the beam being the same number (`beamShare`
   reads no `startPhase`).
4. Ticks but Heat (`dotEntry`, `hitDot`): the entry rises (L6, D1 for Gas), and is multiplied by
   `firedWithin(at - delay, ticks, half) / ticks x seededBeam`, the first at most `F`'s, the second the same number.
5. Heat: the step books `dps x stacks / (p x ticks) x seededBeam` with `p` the Heat procs a second. With `W` and `A` the
   sustained seconds of fire in the window and since the fight began, `stacks / p = W + (1 - exp(-p W)) (A - W)`,
   which rises in `p`, in `A`, and in `W` (its derivative in `W` is `exp(-p W) (1 + p (A - W)) >= 0` as `A >= W`). `dps`
   rises by L6. A product of rising factors. No dilution can occur here, because the mean damage of a proc is never
   taken on its own.
6. `layerRates` without attenuation adds these up. `bypass` is the Toxin part of the direct damage. ∎

**The windows (L6 of section 7, the missing half).** For the fight `F0` from a full magazine and any fight `X` of the
run, over a cut inside a grid step that ends by `fireTime`: section 7 shows the status windows, tick windows and firing
share. Heat reads point values at the midpoint, `P(at) - P(at - length)` and `P(at)`: `F0` has fired without a pause,
so both are the most any trigger has (L1 of this appendix). With a trigger that never pauses (`idle = 0`: melee) every
fight fires alike from any phase, so the same holds for every step, not only those of a first magazine.

**L7 again.** L7 only needs `F0`'s inputs to rise with the cut `e`, not to be continuous: with `e*` the smallest cut at
which the cut step kills by its end, a try with `lasts(e) > e` has `e < e*`, and a try with `lasts(e) <= e` has
`lasts(e) <= e*`, so `min(e, lasts(e)) <= e*` for every try. The jumps are all at grid points (1, 1.5 and 1.75 s, and
the Heat strip's steps, which only go up), so no midpoint crosses one inside a grid step. `seededBeam` is 1 before the
delay and the ramp after, a jump down, but at `at = delay`, which is a grid point too.

**Rounding.** The firing share is `(P(a + e) - P(a)) / (e x sustained)`: for a tiny cut the difference loses digits. The
error in a step's rate is about `2e-16 x P(a) / (fr x e)`, so in the seconds a cut lasts about `2e-16 x` the seconds of
fire so far: 1e-14 s. The attack below saw it as two L7 violations of 1.4e-9 and 3.0e-9 of a rate at cuts under a
millisecond, in 15.7 million. The floor is lowered by `killSlack` (2e-6 s or more) and a billionth of itself.

**Points section 7 left open, settled.**

- *Whose fight.* A run that starts at its on-kill caps (`cappedBuild` returns the run's own build) has `F0` as its
  first fight, at no cost, with the run's own hit cache. Any other run prices `F0` once for the floor alone (a
  *probe*), with no cache shared: it stops at its kill, at the end of its first magazine, or once its floor
  is past the seconds a kill of the run may take on average. No probe is priced when the first magazine is shorter than half the run's mean seconds a kill
  (`PROBE_FROM`), where the floor could say little; that threshold is a guess, none of the four requests is near it.
  A probe costs a run that fits about one fight more (16 to 22 hits in the test runs) and saves a run that is too slow
  most of its fights. Priced only after the run's first fight, and only when ten kills like that one would not fit, it
  costs fewer runs anything but saves less: Soma Prime 382,776 and 618,999 hits instead of the 320,338 and 540,163 below.
- *Same grid with on-kill stacks.* The grids differ only by the breaks of a Heat chain. A chain at the caps means one
  at every count when the run starts without stacks and its own damage procs Heat (status chance, multishot and the
  Heat share above 0: stacks only add procs, L3). Otherwise a floor fight with a Heat chain raises nothing
  (`sameGridBelow`, `SteadyFight.raiseFloor`). A run without on-kill stacks has one build and one grid.
- *The end of the grid.* The floor stops at `GRID_SECONDS - idle`.
- *The fight priced again at its mean stacks* is a fight at fewer stacks; the floor is read from the one at the stacks
  the run starts with.
- *A first fight that lasts past the limit.* While the floor fight is alive at a grid point `t` inside its first
  magazine with `kills x t` past the limit, the run is given up there.

**Built on the branch `research/picker-bounds-2` only, not in main,** behind `fightBounds: { firstFight: true }` (`damage.ts`: `FightFloor`, `runFloor`, `fightFloorOf`, `sameGridBelow`,
`probedFloorTooHigh`, `leastSeconds`, `SteadyFight.raiseFloor`; the uses are in `fightRun`, `killIn`, `advance`,
`tooSlow`). After each kill the run is given up when the seconds gone plus the floor for each kill left pass the limit,
and each later fight may only take what that leaves it.

**Attacks (2026-12-27; scripts in the notes of the session, not in the repo).**

| What | Cases | Broken |
|---|---:|---|
| A+: a step of the first magazine cut anywhere, another phase and a build with any raised field lowered, real and pushed builds, four layers | 15.7 million rates | 0 |
| L7: the same step at a shorter cut | 15.7 million rates | 2, by 1.4e-9 and 3.0e-9 (rounding, above) |
| Whole runs, 2 to 10 kills, real and pushed builds, stack mode as counted and "max": every fight against the floor | 36,422 runs, 196,651 fights | 0 |
| The same runs under limits of 1.000000001, 1.01, 1.1 and 1.5 times their seconds | 158,024 limits | 0 given up |
| Six deliberate breaks (floor past the first magazine, with Cold, from a first fight below the caps, the larger of cut and kill, no slack, no Heat check) | 25 s each | four found within seconds, hundreds of times. Cold: 2 fights below the floor and 1 run wrongly given up in 3,960 runs (the Kohm of the tests), none in a second round of 1,281. The Heat check: never (the case needs a status chance of 0 without stacks) |

In those runs a later fight was faster than the first in about one of twenty, which is what the first magazine and the
caps are there for.

**Measured.** The picker request of a whole riven search (Bombard 150, ttk, 10 kills, limit 128/32), in shortlist mode
with 8 sets and with all rows, one thread. Priced hits, claims 1 and 2 on in both columns; the rows a shortlist can
read, and all rows without one, are the same in every pair.

| Request | Shortlist: without | with the floor | | All rows: without | with the floor | |
|---|---:|---:|---:|---:|---:|---:|
| Hek | 361,157 | 336,122 | -6.9% | 638,549 | 509,846 | -20.2% |
| Soma Prime | 486,946 | 320,338 | -34.2% | 790,285 | 540,163 | -31.6% |
| Nikana Prime | 76,963 | 73,472 | -4.5% | 158,146 | 120,089 | -24.1% |
| Paris Prime | 175,901 | 175,901 | 0 | 259,802 | 259,802 | 0 |

The hits of the probes are included. Soma Prime carries Galvanized Chamber, so nearly all of its runs are below their
caps and probed. Paris Prime has a magazine of one arrow: no floor to speak of. On the Hek half of the runs that reach
a fight have no ceiling (a crit multiplier under 1, section 6), and so no floor either. These are counts, not times: the
rough CPU of the same replays moved from 21.7 to 15.8 s on Soma Prime and within noise elsewhere.

**Tests** (`tests/fight-bounds-more.test.ts`, on that branch): each of the breaks above but the Heat check fails at least one of them
when made in a copy of the code, and so does the flag doing nothing. Two things no test tells apart: a probe that
goes on past its first magazine (more hits, same results; Soma Prime with Serration, Galvanized Chamber and Vital
Sense against a level 50 Bombard, 3 kills, limit 1/1.1 of its seconds: 190 hits for 184), and the pair's limit on
seconds set to the plain mean (no run found where it differs).

**CPU, and the verdict (coordinator's benchmark, 2026-12-27: a warm-up, then 8 runs in turns).** With the floor the picker
takes 0.98 of the CPU time on Hek and on Nikana Prime, and shows no clear gain on Soma Prime and Paris Prime. The hits
it saves are cheap ones (short fights given up a little earlier), and a probe costs whole steps. For about 150 lines
that is too little: **parked**, and the pair bound of section 12 with it. Both stay on `research/picker-bounds-2`.

**Not done.** Whole riven searches with the flag on and off. The attack on whole runs was last run before the floor's
set-up moved into `runFloor` (no change in behaviour meant; the tests ran after). Of the tests only
`tests/fight-bounds*.test.ts` and `tests/run-bound*.test.ts` were run.

---

## Appendix C. The group bound, with rivens

Written 2026-12-23. The code is on `research/group-bound-riven`. The repairs of the bound on one build named here are on main since #425.

**Corrected 2026-12-28 (#507).** The lemma "worth" of section 5 took one maximum over all ticks of a pull, which appendix A had refuted for the bound on one build (#440): it is replaced below. For a node without free slots (one finished set of mods) the ceiling is on main as `src/engine/leaf-ceiling*.ts`, in front of the exact minimum of best first: section 14. The branch's own code still has the old lemma.

### A ceiling for every build below a node of the walk (#351)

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

#### 1. The claim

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

#### 2. What is assumed

1. **The model is the steady estimate.** The claim is about `damage.ts` `fightLengthHit` /
   `fightRun` / `SteadyFight`, not about the game and not about the step simulation.
2. **The plan is covered.** `uncovered()` returns null. It refuses: a base that sets a field outside
   `BASE_FIELDS` (arcanes, buffs, shards, a heavy attack, an Incarnon choice...; a riven is covered
   since section 13), an element bonus that does not come from a mod, one kill,
   exalted and battery weapons, Coda Motovore, Venato Prime and the "next shot" weapons, damage
   attenuation, an Incarnon form, a shell-by-shell reload, any conditional effect, timed, ammo or
   reload buff of the weapon itself, arcane procs, Tau damage that is not from a mod (section 21), a thrown attack, a reload shorter than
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
   analysis of rounding is made, but for one yes or no: whether a physical type, or the last round of a magazine, is there at all (section 21).
   The leaf adds the pools once, in the first slot order's order, and the engine adds them in each build's own.

#### 3. Shape of the proof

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

#### 4. Part A: what one fight books

A fight (`SteadyFight`) goes through time steps. Step [a, b] is priced by one `hitOnce` at the state
of its midpoint and spends `rate x seconds` on the layers in order (`spendLayers`).

##### 4.1 Direct damage is the pulls of the step

`progress` passes `firing = (P(b) - P(a)) / ((b - a) x sustained)`, and `hitOnce` sets
`firePulls = sustained x firing x beam`. `layerRates` gives the direct rate `shot x firePulls`. Over
the step that is `shot x beam x (P(b) - P(a))`, and beam <= 1 (`beamShare` is a share of full
damage). So the direct damage a step can book on a layer is at most the pulls fired in it times the
shot's damage on that layer in the step's state.

`spendLayers` spends time, not damage: a layer gets `rate x (seconds spent on it)`, and the seconds
sum to at most b - a. While shields are up the health also loses `bypass x seconds` (`drainBypass`).

##### 4.2 A proc is booked with at most all its ticks

Slash, Toxin, Electricity, Gas, Blast (`dotShareAt`, not Heat). The settled rate of a type is
`procs per second x damage per proc`. A step multiplies it by
`firedWithin(at - delay, ticking, half) / ticking`. With `half > 0` that is the exact mean over the
step of the pulls fired in the last `ticking` seconds (`pullsIntegral`, closed form), in seconds of
sustained fire. So over the step the type books

    (integral over the step of the pulls fired in (t - delay - ticking, t - delay]) x procs a pull x damage a tick-second.

Summed over the steps this is an integral over the fight. Each pull is inside the window for at most
`ticking` seconds, and `damage a tick-second x ticking` is the damage of the proc. So a pull's procs
are booked with at most all their ticks. The +1 of a merged tick (Gas): section 7.9.

##### 4.3 Heat is booked for at most the length of the fight

`dotShareAt` for Heat uses `stacks <= all`, where `all` is the procs of every pull fired so far, read
at the step's midpoint. A pull fired at time s is counted in the steps whose midpoint is after s.
Their lengths sum to at most T_k. So a pull's Heat procs are booked for at most T_k seconds, each
second one tick.

The settled rest of a fight (`run()` after 48 steps) books a Heat proc with `ticks` seconds instead.
It is only reached after 48 steps, which is at least 213 s (computed for status durations from 0.1
to 8 times: 213 to 247 s), and `ticks = floor(6 x duration)` is at most 48 there. So `ticks <= T_k`
and the bound "at most T_k seconds" holds for those pulls too. This needs a status duration below
about +3400%, which no build reaches (the snapshot's mods add up to far less).

##### 4.4 The state never beats the caps

Every hit of a step is priced from B's build with some number of Viral, Magnetic, Corrosive,
Puncture and Cold stacks and some Heat strip (`steadyStatusDebuffs`, `withSteadyCrit`), and, in a run
with on-kill stacks, at some stack count between 0 and the cap of each conditional effect
(`fightRun`, `runFight`, `meanKillStacks`). Section 7 shows the ceiling is at least the hit at every
such state.

##### 4.5 A fight's stacks

Stacks of a status at a step are `procs a pull x` a mean of `P(t) - P(t - life)` over the step, by
time or by pulls (`stacksAt`, `pulledWithin`). A mean is at most the maximum. Statuses start at zero
with each target, so only pulls of this fight count, and t <= T_k. Hence

    stacks <= min(cap, procs a pull x the most pulls in any min(life, T_k) seconds).

The most pulls in any window of length L of a magazine cycle is the pulls of a window that starts
with a full magazine, P_0(L): a window holds floor(L / cycle) whole cycles, each with one magazine
of fire wherever it starts, and a rest that holds at most min(fire time, rest) seconds of fire.

#### 5. Part A: layers and weights

Take any weights w. Let, for one pull of B in any state: D_l the most direct damage on layer l,
bypass the most Toxin on health past shields, H_l the most Heat on layer l a second, and Q_k,l the
most damage on layer l of all ticks of its procs of timing class k. The classes are the statuses that
tick over the same seconds (`damage.ts` `DOT_TIMING`): Electricity and Gas from the proc on, Slash and
Toxin from 1 s after it, Blast once at 1.5 s.

**Lemma (worth).** The weighted damage a fight books, sum over layers of `w_l x damage on l`, is at
most

    pulls credited x max(D_og x w_og, D_sh x w_sh + bypass x w_he, D_he x w_he)
      + pulls credited x ( sum over k of max(Q_k,sh x w_sh, Q_k,he x w_he) + T_k x max(H_sh x w_sh, H_he x w_he) ).

Argument. Direct: in a step the time is split over the layers, so the weighted direct damage is at
most (pulls of the step) x the largest weighted direct damage of a layer; during the shield phase
the health loses the bypass as well, which is the middle term. Ticks: status damage is not credited
on Overguard (`layerRates`: the Overguard rate is direct only). At any moment the ticks land on the
layer that is up. In a step every status of a class has the same share of its settled ticks
(`dotShareAt` reads only the delay and the length), so the class books at most that share times the
step's seconds times max over the layers of Q_k,l x w_l, and the shares of a class sum to at most the
pulls fired (4.2). Its Heat is at most T_k x max over the layers of H_l x w_l (4.3).

One maximum for all classes is false, and stood here until 2026-12-28: a pull's Electricity can land
wholly on the shields and its Slash, a second later, wholly on the health. Example (a made-up mod on a
Braton against a level 100 Loki Specter, 2 kills): the run takes 7.03 s, one maximum "proved" 10.27 s,
the sum over the classes proves 5.19 s. `tests/leaf-ceiling.test.ts` has it. No set of real mods was
found that breaks it.

The two maxima have to be taken apart. A proc can tick on the shields while they last and its Heat
on the health afterwards. Example: one pull, its proc deals 60 to the shields over its ticks and
nothing to health, its Heat deals 10 a second to health and nothing to shields, 60 shields and 600
health. The target is dead after 66 s with one pull. One maximum over `Q_l + H_l x T` gives 1.9
pulls. This was gap 2 (section 9).

**Lemma (cost).** A fight that ends with health at 0 has booked at least
`sum of w_l x pool_l` on the layers, if the shields were emptied. If Toxin can bypass them
(`bypass > 0`) the shields may be left, so the cost is taken with w_sh = 0. Any weights are allowed,
so that is a valid choice for every kill, and it keeps one formula for all kills of a run.

#### 6. Part A: where a fight ends, and the run

A fight ends in one of four ways.

##### 6.1 The settled rest

After 48 steps, or when the settled state can no longer change: `rest` seconds at the settled rates,
then `secondsToFire(P(t) + rest x sustained)`. The damage booked is exactly that of
`rest x sustained` pulls at settled rates, each with all its ticks, and `secondsToFire` is the time
by which that many pulls are fired (its 1e-9 magazine tolerance is inside `ROUNDING`). No over-credit.

##### 6.2 The step that kills (`killIn`, `killRoot`)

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

##### 6.3 The early finish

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

##### 6.4 A fight that cannot kill

`openFight` returns the settled hit when it never kills. The run then has no time, and the walk
scores it below every build that kills. Consistent with "longer than any time".

##### 6.5 One kill

By 5 and 6.1 to 6.3, for fixed weights w, kill k satisfies

    cost - left undone <= (pulls credited to kill k) x (M + U + V x T_k),

with M the direct maximum, U the tick maximum, V the Heat maximum of the worth lemma. So kill k needs
at least g(T_k) = (cost - left undone) / (M + U + V x T_k) credited pulls.

##### 6.6 The run (Jensen)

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

#### 7. Part B: every number is a ceiling

"The pool at its maximum" is only a ceiling where the result does not fall when the pool grows. Each
lemma says where that is checked. `pools` are the largest sums, `lows` the smallest.

##### 7.1 Pool sums (`sumPools`, `mirrorOf`, `suffixTables`)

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

##### 7.2 Damage per type (`eachCase`, `directCeiling`)

Bounds `build.ts` `moddedDamage`, `damage.ts` `typeDamage` / `shotDamage`.

Before the damage bonus, B's amount of a physical type is `max(0, base x (1 + pool))`: rising in the
pool. Of a combined type the weapon has or a mod adds outright: `base + baseTotal x pool`: rising.
Of a paired element: `own + baseTotal x pool`, summed over the pair: rising. Elements: section 7.13.

Rounding: each type is rounded to the nearest 1/32 of the modded base (`quantizeDamage`), so it is
at most half a step, `baseTotal / 64`, above the unrounded amount. `directCeiling` adds that half
step to every type present. A type whose unrounded amount is 0 stays 0 after rounding, so no type is
missed.

Then `x damageBonus`: `max(0, 1 + baseDamage pool) x max(0, 1 + directDamage pool)`, both rising.
The final factor is 1 here: a mod with `damageMultiplier` is opaque, and without one `finalFactorOf`
returns 1 whatever the overload share. A multiplier of the base (Eclipse) is section 20. Flat base damage, element multipliers, conversions, Madurai,
Plated Round, Compression and the sniper combo are opaque or uncovered.

On a layer: `x location x (1 + modifier)`, times `1 - armour reduction` and Viral on health,
Magnetic on shields and Overguard, the shield's own reduction, the Overguard multiplier. All of
these are constants of the target and the weapon without mods, or status factors of 7.7 and 7.8.
The location is constant because every weak-point and body-shot pool is not followed.
On a body hit three of those pools are inert instead. `profileOf` takes `share = 0` unless the hit zone is the head, so
`location = body`, `headWeight = 0`, the head's crit pair is not computed and `critChance = critChanceBody`.
`weakPointDamageBonus` and `headshotMultiplierBonus` appear only in the head's location and `weakPointCritChance` only in the
head's crit chance; `build.ts` reads the three pools nowhere else for a number of a run (`weakPointsOf` returns the body
multiplier, `shownCritOf` is for display). The hit zone is the search's (`hit`, `headshot`), the same for every build. So an
additive effect on `weakPointDamage`, `weakPointCritChance` or `headshotMultiplier`, conditional or not, changes nothing in a
search that hits the body (`routeOf`: inert). On a head hit, and for `weakPointOverride`, `bodyshotMultiplier` and
`headshotMultiplierMult`, nothing changes: not followed.

Armour floor: with armour each type deals at least 1 a pellet (`max(x, 1) <= x + 1`). The ceiling
adds `types x crit x multishot x faction`.

Then `x average crit x multishot x faction`: 7.3 to 7.5, 7.12.

##### 7.3 Multishot

`max(floor, base x (1 + pool))`, rising in the pool. The floor is 0 for a held trigger, else
`min(1, base)`; both sides read the weapon's own trigger (`attackTrigger`, no Incarnon form here).
Melee Duplicate is not followed.

"Multishot cannot be modified" (the Acuity mods, `multishotLock`): with the lock B's multishot is the weapon's own,
whatever the pool holds and without the floor (`chancesOf`). An unconditional effect of a mod of the order always applies, at
every rank (the lock's value stays above 0), so every slot order of the set has exactly that multishot, and the ceiling takes it.
A conditional lock makes the mod opaque; a lock in the base is not covered.

##### 7.4 Crit chance and tiers (`scalarsOf`, `critOf`)

Chance: `max(0, base x (1 + pool + Gladiator x combo steps) + flat)`, rising in the pool and in the Gladiator value. The
ceiling takes the Gladiator table at the most pieces a completion can have, which is at least the
value at B's pieces because `tableValue` is the largest value of any threshold reached; the Warframe's
pieces are the same number in both. Both floor the sum at 0. Then `+ 0.05 x Puncture stacks`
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

##### 7.5 Crit multiplier

`max(0, base x (1 + pool) + flat) + Cold`, rising. The base is rounded (`quantizeCritBase`) unless
the build turns rounding off. The ceiling used the rounded base in both cases, which is too low by
up to 0.004 with rounding off (Boltor: 1.8 against 1.7973). Gap 4, fixed; in practice the half
rounding step of 7.2 was larger than the loss, so no counterexample exists in the data.

Cold adds at most +1.0 (frozen); every other state is +0.5 or less (`coldCritBonus`,
`ColdTimeline`, `settledColdBonus`). The ceiling adds 1 as soon as a Cold proc is possible.

##### 7.6 Status chance and a type's share of the rolls (`procsOf`)

Chance: `max(0, base x (1 + pool) + flat)`, rising. Tau stacks raise it: section 21.

A type's natural procs a pull are `multishot x status chance x its share of the damage`
(`procRates`). The share is `q_t / sum of q`, with q the rounded amounts. It rises in q_t and falls
in every other q. The ceiling takes `q_t <= most + half` and every other
`q >= max(0, least - half)`, where `least` comes from `lows`: the own mods' elements at their
unamplified value, physical types with every possible malus. A candidate's element counts for
nothing in `least`. The uniform factors after rounding cancel in the share.

##### 7.7 Status caps and windows (`statusCaps`)

By 4.5 a status has at most `min(cap, procs a pull x P_0(min(life, T_k)))` stacks. The ceiling takes
the procs a pull of 7.6 and 7.10, the life `6, 8 or 10 x duration` at the longest duration, the
pulls of the fastest trigger (section 8), and `allowed` in place of T_k when `allowed < 8 s`, else
the whole life. All rising. Caps: Viral, Magnetic, Corrosive 10, Puncture `5 + ceil(pool)`.

Puncture is counted with every crit-only proc landing (`crits = 1`); the other statuses with the
share of hits that crit at the raised crit chance.

Stacks the player gives (`debuffs`) are kept where they are larger. Arcane procs are not covered.

##### 7.8 Armour strip, Viral, Magnetic

`effectiveArmor` falls with the Corrosive stacks and the Heat strip, so the damage rises. Heat strip:
`0.5 x (1 - e^-stacks)` at most, the ramp of `steadyStatusDebuffs` being at most 1. `viralMultiplier`
rises with the stacks. The given flat and percentage strips are constants.

##### 7.9 Damage over time (`dotCeiling`)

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
shares sum to at most 1. It does so for each timing class by itself (section 5): the types of a class
have at most all the rolls too. Where the ticks have only one layer to land on (no shields, or Toxin
damage past them), one class for all is enough and tighter.

Heat a second (`heatPerSecond`): the procs a pull times the tick with its +1, on each layer.
`heatSeconds` is the tick count at the longest duration.

##### 7.10 Guaranteed procs

A forced proc lands at `multishot x chance`, a crit-only one times the share of hits that crit
(`procRates`). The ceiling collects the weapon's own, the node's and, with a free slot, every
candidate's (`ownOf`), each at its largest set factor. A conditional or negative one makes the mod
opaque. Only Hunter Munitions has one in the snapshot.

##### 7.11 Status-type count (`statusTypesAtMost`)

Bounds `build.ts` `ownStatusTypes`, used by per-status-type effects only, which are bonuses (7.1).
B's count is the damage types it deals other than True, plus the types of its forced procs. The
ceiling counts: the weapon's physical types, the extra types the player gives, a type for every two
base elements rounded up, every combined type the weapon has or any mod can add, every forced proc
type. A physical type cannot be added by a mod (`base x (1 + pool)` with base 0). Counting a type
twice only raises the count. A count the player gives is used as it is.

The elements a free slot can add were counted as one a slot. A mod with two base elements (only a
riven) would add two. Gap 5, fixed with `perMod`: the most base elements one candidate has.

##### 7.12 Faction

Bounds `damage.ts` `factionMultiplierOf`: `1 + bonus against the target's faction + bonus against
"all"`. `build.ts` keeps a faction effect under the name it carries (`routeAdd`), and the two names
are all that is read, so an effect that names another faction does nothing against this target and
is left out, bonus or malus (`routeFaction`). Until section 13 a bonus was counted whatever faction
it named, which was valid and looser, and a malus was opaque.

The factor enters the direct damage once and a tick twice (the seed and the tick, 7.9). Both rise
with it while it is at least 0. A malus can take it below 0 in principle (a riven card typed in with
a value past x0), and a negative factor squared is positive: no answer when the least a completion
can have, `1 + lows[faction]`, is below 0 (`scalarsOf`). Only a riven has a faction malus.

##### 7.13 Element pairings and slot orders (`pairingsOf`, `eachCase`)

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

Conditional or negative elements and conversions are opaque. Tau does not pair with elements: section 21.

##### 7.14 Set bonuses

Gladiator and Vigilante are the only table sets `build.ts` reads (`setValue`), and both only raise
(7.4). Amplify sets multiply a mod's own effects; the largest factor at the most pieces possible is
used for bonuses and for the low of maluses (7.1).

##### 7.15 Later kills, on-kill stacks, and a conditional fire rate

A later kill starts with fresh statuses and at some magazine phase; 4.5 covers the phase. On-kill stacks only move conditional
effects between 0 and their cap (also the fractional mean stacks of a fight that outlasts the timer), which 7.1 covers: `plain` has
them at the cap, `low` has them off. Conditional effects are followed on pools where more is more damage (`CONDITIONAL_POOLS`),
and on the fire rate of a trigger that is never idle (below). On magazine, reload, duration or a damage type they make the mod
opaque, and so does a conditional fire rate on a trigger with idle time.

**A trigger that is never idle.** The weapon without mods, at both ends of its base's stacks (section 15), has a reload time of 0,
no reload delay and no spool-up (`neverIdle`: `baseStats.reloadTime === 0`, no `baseStats.reloadDelay`, `spoolSeconds === 0`,
`reloadTime === 0`). That is every melee weapon (226 of them covered, plus 8 arch-melee), Epitaph and Epitaph Prime, and the
four sentinel weapons with a fire rate lock; among exalted weapons, which are not covered anyway, also one held beam.

*Lemma N1 (it stays never idle).* Every build B of the search has reload 0 and spool-up 0 at every stack count. `reloadTimeOf` is
`delay + (reload - delay) / (1 + speed)` = `0 / (1 + speed)` = 0 for `1 + speed != 0`, and the ceiling gives no answer when
the lowest reload speed a build can have reaches -100% (8.2, gap 6). A shell-by-shell reload and a battery weapon are not
covered; a battery from an arcane (Pax Charge) is part of the base and shows in its `reloadTime`. The spool-up is a table by
weapon name. Stacks of the base leave all of these alone (`FIXED_BY_STACKS`, `SAME`).

*Lemma N2 (the pulls are the seconds times the fire rate).* For a never-idle build with fire rate f, `pullsBy` returns
`t x f` from every magazine phase, `pullsIntegral` returns `f t^2 / 2` and `firingStretches` the whole interval. With an ammo
cost of 0 that is the first line of `pullsBy`. Otherwise the cycle is the magazine's fire time F alone, and
`since(t) = (floor(t / F) x F + min(F, t - floor(t / F) x F)) x f = t x f`. So the phase `fightRun` hands from one fight to
the next has no effect, although it is taken modulo the cycle of the run's first build while every fight has a build of its
own. [measured: 400,000 random never-idle triggers at random phases; largest difference 1.8e-12 pulls and 4.2e-9 pull-seconds,
both far inside what `creditedPulls` adds (at least 2e-7 pulls a run: 6.2).]

*Lemma N3 (the fire rate between its ends).* B's fire rate is the weapon's own under a fire-rate lock, else
`max(0.05, base x (1 + sum) x own factor)` (`firingOf`), which does not fall when the sum grows (base and factor are not
negative). By 7.1 the sum is at most `pools[fireRate]` at every stack count B can have: whole stacks earned by kills
(`nextKillStacks`: between 0 and the cap), a pinned count (`conditionStacks` takes `min(stacks, cap)`), stack mode `max`
(the cap), the mean stacks of a fight that outlasts the timer (`meanKillStacks`: at most what the fight started with), and
none at all for a condition the build cannot meet (`resolveGated`). A conditional malus counts only in `low`. So
`f_B <= f_max`, the fire rate of the ceiling's trigger (8.2), in every fight of the run. An unconditional lock sets both to
the weapon's own; a conditional lock is opaque.

*What changes in the proof.* Fight k of the run is priced with a build B_k: B at that fight's stacks, with fire rate f_k.

- Part B. The lemmas of section 7 bound B's numbers a pull "in every state B's fights can be in" and were written for
  completions whose fire rate differs from the node's fastest one (section 1), so none of them assumes that B fires at the
  ceiling's rate. The trigger enters them twice: the status windows (7.7, next point) and the +1 of a merged tick (7.9), whose
  bound `1 - e^-x <= x` is per proc at any rate. Besides the trigger, `build.ts` reads the fire rate for the spool-up (0 here),
  Primary Plated Round, Secondary Enervate and the Impact-proc mods (all not followed or not covered), and for uptime factors of
  conditional effects, which are at most 1 (7.1).
- 4.5 and 7.7, status windows. A status has at most `procs a pull x` the pulls of this fight in any `min(life, T_k)` seconds,
  which is `f_k x min(life, T_k)` by N2, at most `f_max x min(life, T_k)`: what the ceiling's `within` grants, its own trigger
  being never idle too (reload `0 / (1 + pools[reloadSpeed])` = 0, spool-up 0).
- 6.2, the step that kills. The over-credit is at most `3 x f_k x |d| <= 3 x f_max x |d|` pull-worths; `creditedPulls` is
  asked with `f_max`.
- 6.6, the run. The sentence "the pulls fired in the run are P_0(S)" needs one trigger for the whole run and is replaced:
  fight k fires `f_k x T_k <= f_max x T_k` pulls (N2, N3), so the run is credited with at most
  `f_max x S + kills x slack = creditedPulls(pullsBy(fastest, S))`. Kill k still needs `g(T_k)` credited pulls (6.5: g is made
  of the ceilings, which hold for every B_k), and Jensen gives `K x g(S / K)` as before.

*Held triggers.* A pull of a held trigger is one tick of ammunition at the fire rate, its beam share is at most 1 (4.1) and its
multishot floor is 0 (7.3). Nothing else is special: N1 to N3 do not read the trigger type.

*What the model does not have.* No cap on the attack speed other than the floor of 0.05 and the lock, and no combo counter that
grows with the hits of a fight: the combo is the search's own (`comboHits`), and Initial Combo mods only count on weapons with
an ability combo, which are exalted and not covered. An upper cap on the attack speed would keep N3 (`min(cap, .)` does not
fall when the sum grows). A combo that builds with the pulls fired would make a pull's damage depend on the pulls before it
and would need a lemma of its own.

*Stacks of the base on the fire rate* (Arcane Strike at stack mode `max`) stay refused ("stacks that move fireRate"): the same
lemmas should hold for them, but no attack on it is on record.

*A trigger with idle time* stays refused. The variant `noReload` of 8.3 (`fire rate x allowed` pulls, no reload) would be valid
for it by the same argument, since `pullsBy` never rises faster than the fire rate at any phase; it is not built
(three mods: Gorgon Frenzy, Sudden Justice, Measured Burst).

The group ceiling therefore also covers builds for which the bound on one build says nothing (`atFullStacks` null because
the fire rate moves, crit below 1).

#### 8. Part C: the pulls a run has

##### 8.1 `pullsBy` is monotone

Is `pullsBy` rising in the fire rate f and the magazine, and falling in the reload? Yes. With S =
magazine / ammo cost shots a magazine and R the reload (and spool-up), the j-th pull is fired at

    tau(j) = j / f + (ceil(j / S) - 1) x R,

and `pullsBy(t)` is the largest j with tau(j) <= t (checked against the code's closed form: inside
a magazine and inside a reload). tau falls with f, falls with S (fewer reloads before pull j) and
rises with R. So the largest j with tau(j) <= t rises with f and S and falls with R, at every t.
`tests/group-bound.test.ts` checks it on 4000 random triggers at 8 times each.

##### 8.2 The fastest trigger of the node (`scalarsOf`)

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

##### 8.3 The two variants

- Default (`exactKills`, walk option `groupBound: true`): the pulls above.
- `noReload` (`exactKills: false`, walk option `'no-reload'`): `fire rate x allowed`, as if the
  trigger never reloaded. That is at least `pullsBy`, so it follows from the default's proof and is
  only looser. It was the default while the step that kills had no guarantee (before #420): then a
  kill could be timed before its pulls were fired, and the reload time was the slack that hid it.

#### 9. Gaps found, and what was done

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
| 9 | A physical type at exactly -100% over three bonuses or more: the build's own sum can leave a crumb of 1e-16, which counts as a type, where the leaf's sum gives 0 (section 21) | Yes, with a typed riven and the rounding off: Convectrix vs Corrupted Heavy Gunner 200, Steel Path, 213,906 s run, more than that "proven". Not found among the slot orders a walk asks for. | `amountsOf` `CRUMB` | `leaf-ceiling-rounding.test.ts`: "a type at exactly -100%..." |

The counterexample of yesterday's 'exact' variant (Tonkor vs Flossy Sawgaw 187, 32.277 s against a
claim of 32.359 s) was `killRoot` returning a time at which the pulls had not dealt the damage. #420
fixed `killRoot`; 6.2 is the proof that what it returns now is enough. The test is
"a run that needs another shot after a reload stays under the ceiling".

#### 10. What is not proven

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

#### 11. Checks

Numbers of 2026-12-23, this branch. Scripts: the scratch folder named in the hand-over, `check4.ts`
(attack), `same.ts` (kept builds), `bench5.ts` and `prof3.ts` (speed).

##### 11.1 The attack against the true best completion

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

##### 11.2 The kept builds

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

#### 12. Speed, and the recommendation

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

#### 13. Rivens

Added 2026-12-23. Code: `group-bound.ts` `rivenOf`, `bareBase`; `group-bound-mirror.ts` `virtualMod`,
`virtualMirror`, `routeFaction`; `group-bound-riven.ts`. Scripts, logs and profiles: the notes folder
named in the hand-over, `riven/`.

##### 13.1 What is claimed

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

##### 13.2 A riven is a mod of the node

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
| `notePhysicalMod` | none: a riven's physical bonus counts as a mod's for Tau | the leaf treats it the same way, in the riven's slot (section 21) |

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

##### 13.3 Section 7 and 8 read again for negative sums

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
| Weak Point Damage, Weak Point Critical Chance | the head only | | inert on a body hit, opaque on a head hit | 7.2 |
| Ammo Efficiency | read by `build.ts`, not followed | | opaque: no answer | assumption 3 |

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

##### 13.4 Two and three base elements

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

##### 13.5 A value that is only known as a range

`virtualMirror` takes a stat at its two ends. An effect's value is linear in the roll and enters
exactly one pool (or one element), so for any roll the pool's sum lies between the sums at the two
ends. `plain` gets the larger end and `low` the smaller. Section 7.1 only needs
`low <= real sum <= plain` for the node's own mods and `max(0, plain)` for a free slot, so the proof
is unchanged: it is the same argument that already covers a conditional effect anywhere between no
stacks and its cap. Unlike a conditional effect the value does not change during the run, which is
why a range is also allowed on the pools conditional effects are not followed on (fire rate,
magazine, reload, duration, a damage type): the trigger of the run is one trigger.

The two ends must add the same elements and no guaranteed proc, or the stat is opaque.

##### 13.6 The riven's stats as the candidates (claim b)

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

##### 13.7 What reading it again found

Gaps 7 and 8 of the table in section 9. Neither is reachable with a riven the game can roll, and
both are closed. The first version of the faction rule kept "a bonus counts whatever faction it
names" and added the malus on top; the least sum for the guard of gap 7 was then too high whenever a
build held a bonus against another faction. Now a faction effect counts for its own faction only,
which is exact.

##### 13.8 Checks, and what the ceiling does in a riven run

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

##### 13.9 Where the time of a riven search goes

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

##### 13.10 What is not proven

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

---

#### 14. The leaf: a finished set of mods (#507)

`src/engine/leaf-ceiling.ts`, `leaf-ceiling-case.ts`, `leaf-ceiling-mirror.ts`. Best first
(`priceBlock`) asks it for every slot order before the build is resolved, and works out the exact
minimum (`fewestRunSeconds`) only for the orders that come up. The schedule and its proof are in
[damage-as-formula.md](damage-as-formula.md), section 12.9: any proven lower limit may stand in front.

**Claim.** For a covered search, a set of mods and one of its slot orders B, with `limit` seconds: if
the ceiling says `t`, then B's run of kills takes more than `t` seconds or `t` is 0.

**Proof.** The claim of section 1 with `free = 0`, and three simplifications of the code. (1) No
candidate can be added, so the suffix tables, the extra elements and `perMod` fall away: the pools are
the sums over B's own mods. (2) The pairing is read from B's own slot order, the weapon's elements
last, as `combineElements` does it, instead of being looked for among all pairings: it is the case
that section 7.13 matches B with. A riven stands in its slot (`rivenSlot`). (3) The answer is a time
and not yes or no: the ceiling is built for runs of at most `limit` seconds, and `t <= limit` is a point
where the pulls needed (1 - 1e-6 of them) still exceed the pulls credited. If B's run took `S <= t`
seconds, the pulls needed at `t` would be at most those needed at `S`, those at most the pulls
credited at `S`, and those at most the ones at `t`: a contradiction. The bisection needs no
monotonicity in floating point, since any point where the comparison holds is a valid answer.

**What it does not cover** (no answer, and the order goes the old way): everything `uncovered` names
(section 2, point 2), a set with an opaque mod (the Sensate mods are followed since section 21), objectives other than time to kill and kills per
minute, a required status, one kill, and missions. Groups are section 16, all-rounder sets section 17, dps section 18.

**Sharpness and cost.** performance.md, #507.

#### 15. What the base brings: arcanes, buffs, shards, Incarnon perks and forms (#512)

`leaf-ceiling-base.ts`. The base is resolved without mods by `build.ts` itself, at two ends of what its own stacks can count.

**What moves.** The value a source of the base adds to a pool does not read the mods, apart from per-status effects, on-reload effects,
Primary Compression, conversions and perks gated by the crit chance: all refused. Between two builds of a search, or inside one run, a
source of the base changes its stacks in three ways only: a run of kills earns them (`runKillSources`: 0 to the cap), they build up inside a
fight (`arcaneBuildUp`: 0 to the counted ones), or the build can never trigger them (`resolveGated`: 0 or the counted ones).

**Claim.** Let `most` be the base with the earned sources at their cap, `least` the base with every moving source at 0. If the two differ only
in pools where more is more damage (`RAISED`), `most` is the larger one there, and every moving source is an arcane, then the claim of
section 14 holds with the largest sums taken from `most` and the smallest from `least`.

**Proof.** A pool is a sum over sources, and a moving arcane adds `value x min(stacks, cap)` with a positive value (true of all 51 weapon arcanes;
checked in the data). So at every reachable stack count the base's part lies between `least` and `most`, and with the mods' part between
`lows` and `pools`. No lemma of sections 7 and 8 uses that the weapon's own part is one number, only `lows <= sum <= pools`. A build
whose arcane builds up inside a fight is priced twice, but its score is still one steady run at some stacks in between, so the
ceiling holds for it although `fewestRunSeconds` says nothing there.

**One resolve is not enough.** With the base as counted, 856 of 10,739 random orders with Merciless or Dexterity were claimed too slow, by up to
2.98x: these arcanes count no stacks before the first kill.

**Flat base damage** (217 of 748 Incarnon effects). `spreadFlatBase` adds `F x D`, `D` the damage bonus, in proportion to the types' amounts `q_t`.
What a point of it deals on a layer is the mean `sum q_t on[t] / sum q_t`: at most the largest `on[t]`, and at most
`sum most_t on[t] / sum least_t`. The ceiling takes the smaller one. The ticks' seed uses `base x D + F x D'`.
Since #476 `D' = 1 + pool - overload` stands for `D` here, times `1 + directDamage` in the hit: an adding per-status bonus is not on `F`.
Every other part of the pool only rises with the stacks, so `D'` at the largest sums is the largest `D'`.

**Read apart:** a Violet shard's Electricity is an amount of the weapon's own and pairs like it, Emerald shards raise the Toxin ticks and the Corrosive
cap, a form has its own trigger and its charges ignore magazine mods.

**Refused by name:** base elements from buffs (they pair after the mods' elements), arcane procs, on-reload, ammo and timed
buffs, per-status effects, shell reloads, spectral forms, heavy attacks, zoom.

**Checked:** in a prototype 66,122 random slot orders of 4,562 trees, on this code 141,000 more, 49,000 of them on its last version (all kinds of bases
mixed, some searches climbing towards the tightest case): none claimed more than the real run; the closest was 0.9988 of it. Tests:
`tests/leaf-ceiling-base.test.ts`.

#### 16. The group objective (#526)

The group score is 1 over the seconds to clear five enemies standing together (`GROUP_SIZE`). `groupClear` in `damage.ts` works them out per
fight as `timeToKill * work(c)`, where `c` between 0 and 1 is the share of their health that Electricity, Gas, Blast, a kitgun's zone or Exodia
Force take from the others during a kill, and `work(c) = sum over j = 0..4 of max(0, 1 - j c)`.

**Claim 1.** The group's clear is at least the kill time, also as floats. **Proof.** The term for `j = 0` is exactly 1 and the others are at least 0,
so the float sum is at least 1, and rounding is monotone. For a run of several kills both sides are means of the same fights, added in the
same order. So a run longer than `kills / floor` scores below `floor`, and every limit for time to kill holds (`secondsAllowed`).

**Claim 2.** An order that spreads nothing has `c = 0`, so its clear is exactly five kills and its limit is five times that of section 14.
**Which orders.** Those without any Electricity, Gas or Blast in the largest amounts of section 14, without a guaranteed proc of these types, and
without a zone or Exodia Force in the base. Everything else that hurts the neighbours is refused before (exalted weapons, arcane procs).
The elements are paired per slot order, so two orders of one set can differ. Chains and explosions do not count: they add to the
group's damage per second, not to its clear.

**Checked:** 5,690 random orders in a prototype against their real clears, none quicker than its limit, the closest at 0.9975; on this code every
order of the sets in `tests/group-limit.test.ts`.

**Orders that do spread** count as one kill here; section 19 has a sharper limit for them. Open: an order whose base has a zone or Exodia Force still counts as one kill.

#### 17. An all-rounder set: one key for a slot order from one leaf ceiling per enemy

A set scores a build by its values v_i on the enemies i (time to kill or kills a minute, steady, `noKillBelow` = 0) against
the best known value b_i of each enemy: `ratio_i = w_i x b_i / v_i`, and
`score = W / sum_i ratio_i` (mean, W the sum of the weights w_i) or `1 / max_i (b_i / v_i)` (max; `w_i = 1`, `W = 1`).
A floor f on the score allows a budget `A(f) = W / f x (1 + 1e-9)` (`RatioBudget`): a build with `sum_i ratio_i > A(f)`
(max: one `ratio_i > A(f)`) scores below f.

Let `t_i = secondsAllowed(objective, kills, b_i)`: the run seconds on enemy i at which the value is b_i (`pruning.ts`; it
holds the tie nudge of the objective and a factor `1 + 1e-9`). A run of S seconds on enemy i has `v_i <= b_i x t_i / S`,
the statement `secondsAllowed` exists for (section 3), so `ratio_i >= w_i x S / t_i`.

*Claim S.* Let c_i be the leaf ceiling of a slot order on enemy i (sections 14, 15: no run of the order on i takes fewer than
c_i seconds; 0 where the ceiling says nothing or the enemy is not covered). Then every build of the order spends
`ratio_i >= r_i := w_i x c_i / t_i x (1 - 1e-12)` on enemy i, and the order's key
`k = sum_i r_i` (max: `max_i r_i`) is a lower limit on the budget it spends. An order with `k >= A(f)` holds no build with a
score of f or more.

*Proof.* `S_i >= c_i` for every build and every i, so `ratio_i >= w_i c_i / t_i >= r_i`; sum or maximise over i. The factor
`1 - 1e-12` pays for the rounding of the product and the sum. For an enemy without a ceiling `r_i = 0 <= ratio_i`. QED

*The limit a ceiling is asked with.* The leaf ceiling answers "at least `min(c, limit)`" (section 14). Enemy i is asked with
`limit_i = A x t_i / w_i x (1 + 1e-9)`, the run that spends the whole budget alone: an answer at the limit gives
`r_i >= A`, which is all the walk needs to know. The limit is capped at `LONGEST_RUN` seconds (the bisection is exact to
`limit / 2^24`); a capped answer is still a lower limit on the run (section 14: "more than t seconds" holds for every
`t` the ceiling returns, whatever the limit), only a lower one.

*A seeded budget.* When a build of the order is priced, its enemies are priced one by one, each with a floor on its value:
the budget left (`RatioBudget.least`). With the r_j known, the enemies not priced yet will spend at least `sum r_j`
(max: `max r_j`), so

- the build is given up before it is resolved when `k > A`, and after any enemy when `spent + sum_{j not priced} r_j > A`;
- enemy i is asked for a value of at least `w_i b_i / (A - spent - sum_{j not priced, j != i} r_j)`.

Proof: the final sum is `spent + ratio_i + sum_{j != i, not priced} ratio_j >= spent + ratio_i + sum r_j`; it stays within A
only when `ratio_i <=` the room above, which is `v_i >=` the value asked. For max nothing changes per enemy
(`b_i / A`); only the early give-up uses the r_j.

*What does not need a refusal.* Kills a minute: the same claim with its own t_i. Enemies at different levels, Steel Path or
Eximus: each enemy has its own ceiling of its own scaled target. A required status: a build without it has no score and is
never kept, whether an order is skipped by its key or priced (the count of given-up builds changes, no list does).
Weights: inside r_i.

*What is refused.* `noKillBelow > 0` (a build that does not kill an enemy is scored by its progress, not by run seconds), a
mission or a simulated run, one kill, dps (a build that never kills has a rate of its own), a best of 0.

*What is built* (`set-key.ts`). `priceBlock` sorts a block by the first covered enemy's part alone (one ceiling an order). The
scorer asks for every enemy's part when an order comes up, gives it up before resolving it when they pass the budget, and
seeds `RatioBudget` with them otherwise. Keying by all enemies at once was slower in every search tried.

*Attacked* on 4,205 random slot orders (75,948 parts and 20,805 keys against the engine's own runs, 16,600 seeded scorings; 2 to 5
random enemies, mean and max, time to kill and kills a minute): no part, no key above what the order spends, and no build
given up at or below its own score. Closest: 0.9985. Four broken versions (a `max` set keyed by the sum, every enemy keyed by
the first one's ceiling, weights counted in a `max` set, an enemy's own part counted against it) each fail `tests/set-key.test.ts`.

#### 18. dps: the same ceiling, for orders that are proven to kill

*What the engine reports.* For a steady run of K >= 2 kills (`fightRun`):

1. Every fight kills, in a finite time. A fight's hit has `totalDps = pools / T` when its settled hit kills (`hitOnce`), and
   the stepped fight turns that into `pools / seconds` (`finish`). The run reports
   `first.totalDps x first.timeToKill x K / S`, which is `pools x K / S` up to three roundings (S: the run's seconds).
   [measured: largest relative difference 6.7e-16 over 66,850 killing runs.]
2. A fight's settled hit does not kill (`timeToKill` null). The run returns that fight's hit as it is, with
   `totalDps = layerDps.health + layerDps.overguard`: a rate that has nothing to do with the run's seconds, and can be above 0
   (a tick still hurts, or two negative factors make a positive one).
3. A fight takes infinitely long. Then the run reports 0 or NaN, which is above no floor.

(A first fight of 0 seconds is returned as it is, like case 2, with run seconds of 0. A ceiling above 0 rules it out: by
section 14 the run takes more than c seconds.)

*Claim D.* Let c be the leaf ceiling of a slot order (sections 14 and 15: no run of the order takes fewer than c seconds),
and let the order pass the kill test K below. Then every build of the order has `dps <= pools x K / c x (1 + 4e-16)`. So an order
with `c >= secondsAllowed('dps', K, floor, pools) = pools x K / floor x (1 + 1e-9)` scores below the floor.

*Proof.* By K every fight of every run of the order is in case 1 or 3 (lemma K). In case 3 there is nothing to show. In case
1 `dps = pools x K / S` up to 4e-16 and `S >= c`. The factor `1 + 1e-9` is the one `secondsAllowed` already has, far above the
rounding. Without K the claim is false (case 2), so the ceiling gives no answer (0) for an order that does not pass.

*The kill test K* (`killsAtLeast`), on the order's pools at their lowest sums (`lows`, section 14) and the base at the least
its stacks count (section 15). All must hold:

| Condition | What it rules out |
|---|---|
| `1 + lows[baseDamage] > 0` | a base damage bucket at or below 0 (-damage riven, the malus of a mod): no hit, or a negative one |
| `1 + lows[directDamage] > 0`, `1 + lows[faction] > 0` | the same for the direct-damage and faction factors |
| `1 + lows[statusDamage] >= 0`, `1 + lows[each base element] >= 0` | a tick below 0: `tickScale` clamps neither factor (no element malus exists today), and a negative tick could outweigh the hit |
| the least multishot above 0, and the weapon's own above 0 | no pellet (a held beam has no floor of 1) |
| the location factor above 0, the Overguard damage factor above 0 | a zero body or weak-point factor of the target, a base that deals nothing to Overguard |
| the least crit multiplier `>= 1`, or the largest crit chance `< 1` | a mean crit factor of 0: `critTierAverage` floors every tier at 0, so the mean is never negative, but with `m < 1` and a chance of 100% or more every tier a hit can have may be at the floor |
| for every layer the target has (Overguard, shield, health): a damage type whose least amount is above half a quantum (`base / 64`, with a margin of 1e-9 of the base) and whose factor on that layer is above 0 | a layer nothing can damage (shield: a type the shield ignores; the shield may also be passed by Toxin on health) |

*Lemma K.* If K holds, the settled hit of every fight of every run of the order kills in a finite time or the fight is
infinitely long. Proof: by section 14 every pool sum of every build of the order, at every stack count, is at least `lows`,
and by section 15 the base's own numbers are at least those of `least` on the pools K reads. Each condition is a product of
factors that do not fall when a sum grows, so each holds for the build at each fight's stacks. Then one pull's direct damage is
a product of factors above 0 on every layer present: amount (a type that survives quantization: more than half a quantum rounds
to at least one), the type's factor on the layer, multishot, mean crit, location, faction, the damage buckets. Ticks are not
negative (`1 + statusDamage >= 0`, every other factor of a tick is one of the above or a count). So every layer's rate is
above 0 and `killOf` returns a time. The stepped fight ends as well: if none of its 48 steps kills (a step inside a reload has
no direct rate), the rest is spent at the settled rate, or at that of the settled Cold cycle, and both are above 0. Attenuation only scales rates by a factor in (0, 1]; the ceiling does not cover such targets anyway (gap list).

*The guard G* (`bareBaseKills`). Asked once for a search: the engine's own settled hit of the base without mods, at `least`,
kills in a finite time above 0. K reasons about formulas; G catches what is not in a formula, such as a fault in a weapon's own
data that makes a rate NaN. No ceiling for dps when G fails.

*What K is not.* Not necessary: an order that fails K may kill (its ticks may make up for a zero direct hit); it is then priced
by the exact limit as before. K does not read the armour: armour never takes a positive hit to 0.

*kills = 1* is not covered: `secondsAllowed` is infinite there for every objective.

*What is built* (`leaf-ceiling-kills.ts`; `CeilingPlan.mustKill`). An order that fails K gets no ceiling and goes the old way.

*Attacked* on 52,609 random slot orders that pass K and have a ceiling, most of them drawn with large riven maluses: every one
kills, and none has more dps than its limit (closest 0.9987). Of the orders K turned away, 3 had more
dps than their limit, by up to 3.7 times.
The layer conditions decide on weapons with one damage type: a Sonicor whose riven takes 98.9% of its Impact, with Pathogen Rounds
against a Treasurer, never kills and reports 360 dps, where the bare limit says at most 6.4.

#### 19. The group objective: orders that spread

`leaf-ceiling-seconds.ts` `fewestGroupSeconds` and `mostCarried`, `leaf-ceiling-case.ts` `dotCeiling` (`spread`), `run-bound.ts`
`SpreadCeiling`. Section 16 takes an order that spreads for a single kill, up to five times too little. This section limits what one
kill can take from the neighbours by the length of that kill.

**Setting.** A covered search (sections 2, 14, 15) with the group objective, `n` enemies (`targets`, a whole number: `groupWork` counts
to the number as given, the engine rounds it down first), K kills, a base without a kitgun zone and without Exodia Force (with one the order
keeps the limit of section 16). B is one slot order of a finished set, `most` its ceiling (`caseCeiling`), H the health pool, `firing`
the fastest trigger of 8.2 with fire rate f, `P_0` and `PI_0` its `pullsBy` and `pullsIntegral` from a full magazine. For fight k of B's run:
`T_k` its seconds, `c_k` its `carried` (`groupClear`), `w(c) = sum over j < n of max(0, 1 - j c)` (`groupWork`). The run's group seconds are
`G = sum over k of T_k w(c_k)`: `fightRun` returns their mean, and with one fight for all kills the same number K times. The score is
`tie x K / G` with `tie <= 1`. Facts F1 to F8 and lemmas L1, L4 and L5 are those of appendix B.

**What a kill carries over.** In a covered search without zone and Exodia Force only the Electricity and Gas ticks and the Blast of the fight are left:
`c = min(1, (chainDamage + blendBlast(blast)) / H)`. Both are damage on health, whichever layer is up.

**The five numbers** (`SpreadCeiling`), for one pull of B in any state its fights can be in:

- `chain = Q_0`: every tick of its Electricity and Gas procs. This is the health side of timing class 0 as `dotCeiling` works it out for
  `parts`, a ceiling by 7.9 and 7.10.
- `tick = r_0`: the ticks of those procs that land in one second (lemma S0).
- `burst = 10 x Q_2`: its Blast procs at the 300% of a burst. `Q_2` is the health side of the Blast class, one hit of 30% (7.9).
- `blastProcs = q`: how many Blast procs, at most the largest share of the rolls plus the guaranteed ones (7.6, 7.10).
- `fuse`: 1.5 s times the longest duration factor (7.7).

`idleMost`: the longest B's trigger is silent between two magazines: the reload at the least reload speed plus `spoolSeconds` of the largest
magazine at the lowest fire rate (each shot below full rate adds a term with 1 / fire rate). `scalarsOf` has refused `1 + lows <= 0` before.

**Lemma S0.** `r_0` is at least B's. *Proof.* A proc's ticks land one a second for `ticks_B` seconds, so B's number is
`dps / (sustained x ticks_B)`, summed over the two statuses. Electricity: procs a pull x crit x raw tick x health factor, each at most the
ceiling's (7.4, 7.6, 7.8, 7.9, 7.10). Gas: the same with `kept <= 1`, and the merged +1, which is `plusOne / (sustained x ticks_B)` with
`plusOne <= procs a second x 6 d_B x scale` (d_B the duration factor), so at most procs a pull x scale x `6 d_B / ticks_B`, and
`6 d / ticks < 2` as for Heat (7.9). The code takes `procs x (crit x raw + 2 x scale)` for Gas and `procs x crit x raw` for Electricity, and for the
status rolls the smaller of "each type at its largest share" and "all rolls on the type that does most" (7.9). QED

For T seconds let `tol = killSlack(T)` and

    n(T)  = P_0(T + tol) + f x tol
    ch(T) = min(Q_0 x n(T), r_0 x (PI_0(T + tol) + n(T) x tol))
    F(T)  = max(1, min(n(T), P_0(fuse)))
    bl(T) = 10 Q_2 x (F(T) + atLeastTen(q x F(T)) x max(0, n(T) - F(T)))
    C(T)  = min(1, (ch(T) + bl(T)) / H)

`P_0`, `PI_0`, `killSlack` and the Poisson tail `atLeastTen` rise with T, and `p + rho x max(0, b - p)` with `rho <= 1` rises in p, b and
rho. So **C never falls**.

**Lemma S1 (what a kill carries).** A fight of B that ends in a kill, takes `T_k <= T` seconds and stays on the time grid (F7) has
`c_k <= C(T)`.

*Proof.* (a) `chainDamage`. Every step adds its seconds times the settled Electricity and Gas dps of the step's hit. By F4 that is, for each of the
two, tick-seconds `TS` times what one pull's procs deal per tick on health in the step's state, with `TS <= min(pulls x ticks_B, PI_0(T_k))` (L4, L1).
The step that kills is booked as L5 says: the windows are asked for `T_k + tol`, with `f x tol` more pulls and `pulls x tol` more
tick-seconds (`killSlack` is four times what L5 needs). So `chainDamage <= ch(T_k)`, by 7.9 for `Q_0` and S0 for `r_0`.
(b) `blendBlast = (1 - reach) x pending + reach x max(pending, bursting)`, `reach = atLeastTen(stacks)`. `bursting` sums over the steps
the pulls of the step x procs a pull x 10 x damage a proc x the beam share, which is at most 1: so `bursting <= 10 Q_2 x n(T_k)`. `stacks` is procs a pull
times `max(1, pulls of the last fuse)`, and those pulls are at most `P_0(fuse)` (L1) and at most the fight's, so at most `F(T_k)`. Hence
`pending <= 10 Q_2 x F`, `reach <= atLeastTen(q x F)`, and the blend is at most `bl(T_k)`. So `c_k <= C(T_k) <= C(T)`. QED

**Lemma S3 (no kill is shorter).** If the pulls one kill needs in t seconds are more than a full magazine's trigger can be credited with
in t seconds (`fewestPulls(most, 1, t) > creditedPulls(P_0(t), 1 kill, t)`), every fight of B that ends in a kill takes at least t seconds.

*Proof.* Suppose `T_k < t`. With the weights of `weigh(most, t)`, 6.5 gives that the pulls the fight is credited with are at least
`fewestPulls(most, 1, t)`. But a window of `T_k` seconds of any trigger of B holds at most `P_0(T_k) <= P_0(t)` pulls (L1, 8.1, 8.2), and the
kill's credit `f x killSlack(T_k)` is at most `f x killSlack(t)`. Contradiction. QED
This is the claim of section 14 for one kill, so the code asks `fewestSeconds(one, 1, cap)`. Its bisection only moves to points where the
comparison holds, so it needs no monotonicity.

**Claim G.** If `fewestGroupSeconds` returns t > 0, B's run never kills or `G >= t`. So with
`t >= secondsAllowed('group', K, floor) = (K / floor)(1 + 1e-9)` the score is below `floor`.

*Proof.* Let `cap = min(limit, 173 - idleMost)`. The code takes `u_0 <= cap` from lemma S3, walks the lengths `u_(i+1) = 1.05 u_i`
and keeps `least = min(cap, min over i of u_i x w(C(u_(i+1))))` until `u_i >= least`. It returns `min(limit, (1 - 1e-9) x K x least)`. We show
`T_k w(c_k) >= least` for every fight of a run that kills. Recall `w >= 1`, so `T_k w(c_k) >= T_k`.

- `T_k > limit`: the ceiling was built for runs of at most `limit` seconds and says nothing here, but `T_k > limit >= cap >= least`.
- The fight leaves the time grid (F7): it lasts at least `t_48 - idle_B`, and `t_48 > 173.35` (appendix B, section 1), so
  `T_k > 173 - idleMost >= cap >= least`.
- Otherwise S1 and S3 hold, so `T_k >= u_0`. If `T_k` lies in a cell `[u_i, u_(i+1)]` that was asked, `c_k <= C(u_(i+1))`, and w falls with c:
  `T_k w(c_k) >= u_i w(C(u_(i+1))) >= least`. If not, `T_k` is past the last length asked, which is at least `least`. QED

`u x w(C(u))` is not monotone: tick-seconds grow with the square of a short kill, so a longer kill can clear its group sooner. That is why the
lengths are walked, and why a cell takes its start as the length and its end for the spread.

**With section 16.** The order's limit is the larger of the two. Section 16 counts the reloads of the whole run, claim G starts every kill from a
full magazine but counts its work. Neither contains the other. Claim G is only asked when section 16's limit is below `limit`.

**Floating point.** The closed forms are taken as exact, as in section 10, point 2. This section adds fewer than 60 rounding steps on
both sides together. One of them is not relative: `atLeastTen` is 1 minus a sum near 1 for small means, so its noise is about 2e-16 absolute and it can fall by that
much. It enters as `atLeastTen x (n - F)`, a relative error of at most `2e-16 x n / F`, under 1e-9 for any kill of less than 5 million pulls.
The factor `1 + 1e-9` on C covers this and the rest; the result is lowered by 1e-9 as well.

**Giving a priced run up by its group seconds** (`damage.ts` `fightRun`, `spentBy`). For the group objective the allowance `giveUpSeconds` is in group
seconds. After j kills the run has spent `g_j`, the sum of its clears so far, which is at least the sum of its kills. If `g_j` is above the allowance A,
so is G, since no clear is negative. If the kills left are proven to take more than `A - g_j` seconds, or the next fight takes more than that, G is
above A as well, since a clear is at least its kill (section 16, claim 1). Nothing is claimed about the build, so this also holds for orders without a ceiling.
It does change what `giveUpSeconds` means for a caller with `targets` > 1, and `HitOptions` says so: such a caller may not pass kill seconds.

**What it does not cover.** A base with a zone or Exodia Force. Fights of 173 s and more count as 173 s less a reload, whatever they spread. The step
simulation. The exact limit (`fewestRunSeconds`) has no group factor.

**Checked.** In a prototype 115,066 random slot orders, 46,528 of them spreading and with a limit: none of 913,744 limits was above the
real clear, the closest was 0.998 of it. A second reading compared 295,806 fights one by one: none carried more than C or was shorter than
lemma S3 says. On the code as built 28,134 more random orders, 11,654 of them
spreading and with a limit: none of 223,424 limits was above the real clear, the closest was 0.994 of it. Tests: `tests/group-spread.test.ts`, `tests/group-spread-proof.test.ts`, `tests/group-give-up.test.ts`. Three parts of the proof are not seen by random orders and
have a case of their own: a cell priced by the spread at its start (an Alternox Prime build whose limit would be 1.4% too high), no kill tolerance (Sancti
Castanas without mods), and fights off the time grid (a made-up gun with a reload of a minute).

#### 20. A final multiplier of the base (Eclipse)

`leaf-ceiling.ts` `finalMultiplierOf`, `scalarsOf`. `damageMultiplier` effects of the base (the Eclipse buff, Melee Careen on a frozen enemy,
the shot after a Secondary Surge) multiply to M. `finalFactorOf` turns M into the factor on a hit, `(1 - s) x M + s`, with s the share of the additive
Condition Overload term in the base damage bucket (`overloadAdd / bucket`). The hit itself is `max(0, bucket)` times this factor.

**Covered:** M is the same at both ends of the base's stacks (section 15: `damageMultiplier` is not among the pools that may move) and at least 1.
A mod with such an effect stays opaque. The ceiling multiplies its base damage bucket by M (`seedBonus`), which carries M into the direct hit,
the flat base damage and the seed of every tick.

**Claim.** The base damage factor of every build B of the order, `max(0, bucket_B) x final_B`, is at most `max(0, 1 + pools[baseDamage]) x M`.

*Proof.* With the bucket at or below 0 the hit is 0. Above 0, s is not negative, because `overloadAdd` is a sum of statuses counted times values
above 0. Then `(1 - s) x M + s = M - s x (M - 1) <= M` for `M >= 1`, and the bucket is at most the pool's. QED
The factor enters the engine at one place (`moddedDamage`), and everything after it is linear in it. So every lemma of section 7 that was shown with the
bucket alone holds with the product.

**Two negative factors.** With s in [0, 1] the final factor is at least 1. But the bucket is `1 + other + overloadAdd`: with `1 + other` below 0 (a riven) and
Condition Overload on top it can be above 0 with `s > 1`, and for `s > M / (M - 1)` the final factor is below 0. That does not happen without a
multiplier. The limit above still holds for that factor alone, but a second factor below 0 makes the product positive again. Of the factors that follow,
only the direct-damage and the status-damage factor can be below 0 (faction is refused there already; crit, multishot and location never are). So with `M != 1` the ceiling gives no answer
when `1 + lows[directDamage] < 0` or `1 + lows[statusDamage] < 0`. No mod reaches that today.

**`M < 1`** is refused: `(1 - s) x M + s >= M` there, so the ceiling would be too low. Only a negative Ability Strength gives it.

**The kill test of section 18** needs no change: it asks for `1 + lows[baseDamage] > 0`, so `0 <= s < 1` and the final factor is at least 1.

**Checked** on 70,441 random slot orders (Eclipse; Condition Overload and the Galvanized mods forced in; Melee Careen; Secondary Surge): none claimed more than the real
run, the closest was 0.9995 of it. Tests: `tests/leaf-ceiling-multiplier.test.ts`, `tests/leaf-ceiling-base.test.ts`.

#### 21. Tau from mods (the Sensate mods)

`leaf-ceiling.ts` `addTau`, `leaf-ceiling-mirror.ts` `notePhysicalMod`, `leaf-ceiling-case.ts` `withTau`. Before, a set with a Sensate mod had
no ceiling. A weapon with Tau, Bind, Marrow or Rend of its own, and Tau from an arcane, a buff or a shard (none exists), are still refused ("Tau damage").

**What the engine does.**

- **Amount** (`build.ts` `addInnateCombined`): `tau = baseTotal x bonus('element:tau') x D`, with D the damage bonus, when that is above 0.
- **Pairing** (`pairTau`, `notePhysicalMod`): the lead is the first bonus above 0 on Impact, Puncture or Slash, in the order of the mods and the
  riven, on a type the weapon has. With a lead p and `tau > 0`: `moved = min(max(0, damage_p), base_p x m_p x D)`, where `m_p` is the sum of all
  bonuses above 0 that mods and the riven give p. Then `damage_p` loses `moved`, Tau goes away, and Bind (Impact), Marrow (Puncture) or
  Rend (Slash) gets `moved + tau`. Without a lead Tau stays Tau. Everything after that treats all types alike.
- **Status** (`damage.ts` `withSteadyCrit`, `withStatusCaps`): a Tau proc does no damage. Each stack adds 10% of the build's status chance, 10 stacks at
  most, for 8 s x duration, none on Overguard. The stacks come from the Tau procs at the chance before this bonus. Procs of Bind, Marrow and Rend do nothing.

**Claim.** For a covered plan and a slot order whose mods are all followed, Sensate mods included, each number of the ceiling is at least the
build's, in every state its fights can be in. So sections 14 to 20 hold for these orders as well.

*Proof.* Take the order's build B in any state. For each pool, `most` and `low` are its largest and least sum over the states (7.1). The bonuses above 0 on a physical type have
a pool of their own, `physicalMod:<type>`. All amounts are before D. With D = 0 the hit is 0 and any ceiling holds.

1. **The lead is the engine's.** `Mirror.leads` lists the physical types a mod gives a bonus above 0, in effect order. `addTau` joins the lists in slot
   order, with the riven in its slot and the Exilus mod last, as section 13.2 does for the elements, and takes the first type the weapon has. That is the engine's
   test. A followed mod is one source. Its physical bonuses are on in every state: one with a condition or a count of statuses makes the mod opaque.
2. **Tau is there in every state or in none.** `scalarsOf` gives no answer when the most is above 0 and the least is not.
3. **Amounts.** Let `x = max(0, base_p (1 + bonus(p)))` be B's amount of p before pairing. By 7.2, `least_p <= x <= typed_p`. B moves
   `min(x, base_p m_p)`, and `movedLeast <= base_p m_p <= movedMost`. So
   - the new type is between `tauLeast + min(least_p, movedLeast)` and `tauMost + min(typed_p, movedMost)`;
   - p keeps `x - min(x, base_p m_p) = max(0, x - base_p m_p)`, between `max(0, least_p - movedMost)` and `max(0, typed_p - movedLeast)`;
   - no Tau is left, and the other types do not change. The weapon has none of the new type of its own.

   Without a lead Tau is between `tauLeast` and `tauMost`.
4. **After pairing** the engine and `caseCeiling` read every type by its index: rounding, flat base damage, modifiers, shares of the status rolls. So 7.2 to 7.9 follow from
   step 3. The kill test of section 18 reads the same least amounts.
5. **Status chance.** B's chance is `q_B (1 + min(1, 0.1 s))` with `s <= min(10, t_B w)`: `q_B` its chance without Tau, `t_B` its Tau procs a pull, w the pulls in the window. `withTau`
   takes each of these at its most, so its chance is at least B's. All of section 7 needs only that. After pairing `t_B = 0`, and the ceiling has no Tau either.
6. **Status types** (7.11). Tau, or what it pairs into, is one more type. `TAU_MARK` counts it. The physical type is counted already. QED

**Rounding: a type that all but vanishes.** Amounts can differ from B's in the last places, and the headroom of 1e-6 covers that. But whether a type is there is a yes or no: any amount above
0 counts as a type, and with armour a type deals at least 1 a pellet. With a riven malus of exactly -100% on p, B's own subtraction can leave 2e-16 where the leaf has 0.
It depends on the order the bonuses are added in, and the leaf adds them once for all orders of a set. It shows only with the rounding of damage off (`quantize: false`) and a weak hit. Convectrix Alt-Fire
with two Puncture mods and Sensate Shell against a Corrupted Heavy Gunner 200: the leaf had 26.7 direct damage a pull on health, the build's own ceiling 27.2.
So `addTau` never lets p go below 1e-9 of what it was. When B pairs, x is within a few units in the last place of `base_p m_p > 0`, so `typed_p` is above 0 and the type is counted.

The same can happen without Tau, to any physical type whose three or more bonuses sum to exactly -100%. This hole was older than Tau: Convectrix with two Slash mods and a malus of -430%
Slash had a limit above its true run. `amountsInto` now counts a type of the weapon while its factor `1 + bonus` is above -1e-9, with at least 1e-9 of its base. In the least amounts those
1e-9 change nothing: the shares take half a rounding step off each type, and the kill test asks for more than one.

The magazine is a yes or no too: at exactly half a round, the order of three magazine bonuses decides whether the engine rounds up (Braton Prime with Magnetic Capacity,
Tainted Mag and Wildfire: 169 or 170). `scalarsOf` adds 1e-9 before it rounds, so the leaf never has a round less than B.

**Checked** on 39,909 random slot orders with Tau (alone and paired; rivens, many with a malus of exactly -100% on a physical type; shields, armour, Overguard; one run with Eclipse in most plans): no
limit above the real run and no number below the build's own. The closest limit was 0.999 of its run. Tests: `tests/leaf-ceiling-tau.test.ts`, `tests/leaf-ceiling-rounding.test.ts`,
`tests/leaf-ceiling-tau-walk.test.ts`. Not covered by them: the riven picker, the step simulation, missions.

#### 22. One fight of the run, asked with the leaf's numbers

`leaf-ceiling-fights.ts`, `leaf-ceiling.ts` `orderFights` and `makeFightLimit`, `bruteforce.ts` `RunBounds.fights`. The engine gives a run up when the fight with the fewest pulls, or the
shortest one, cannot kill (appendix B, claims 1 and 2; `damage.ts` `oneFightTooLong`). It asks that after the build is resolved and its own ceiling hit is priced. Both
questions only need numbers that are at least the build's, and the leaf has them without resolving anything. The walk asks them for each slot order it is about to price.

**Setting.** As section 14: a covered plan, one slot order whose mods are all followed, K >= 2 kills. Notation: `F` is the order's ceiling trigger with fire rate `f`, `P(t)` its `pullsBy` from a full magazine,
`I(t)` its `pullsIntegral`, `tol(x) = killSlack(x) = 4e-6 x max(0.5, x / 8)`, `idle` the longest silence between two magazines (`idleMostOf`). `c(A, m)` is `caseCeiling` for fights of
at most `A` seconds and at most `m` pulls: each status window holds `min(m, P(min(life, A)))` pulls (`Scalars.mostPulls`).

**The shortest fight** (`fightTooLong`). `T = S / K + tol(S / K)`, asked when `T + idle < 173`. `n = P(T) + f tol(T)` and `c' = c(T, n + f tol(T))`. True when (a) `fewestPulls(c', 1, T) > n`, or (b) `cannotKill`
says so for `n` pulls, with `min(n x (Heat ? T : ticks_e), tickSecondsBy(e, T, I)) + n x tol(T)` tick-seconds for each status e.

**Claim.** If it is true, the run of K kills of every build of the order (the steady estimate; a run that never kills takes forever) takes more than S seconds.

*Proof.* Let B be the order's build, and suppose its run takes `S_B <= S`, with fights of `T_1 ... T_K` seconds and `N_1 ... N_K` pulls. We show that both (a) and (b) are then false. First four facts.

1. **The leaf is at least B's hit, with the capped windows too.** By sections 7, 8 and 14, `P(t)` is at least B's pulls in any stretch of t seconds, `f >= f_B`, and every number of the ceiling is at least B's in every state its fights
   can be in. A fight's length enters that proof in one place, the stacks of 4.5: procs a pull times the pulls in the window. Those pulls are pulls of this fight. So in a step by whose end at most m pulls of the fight are fired, the
   stacks are at most procs a pull times `min(m, P(min(life, A)))`. Nothing else in `caseCeiling` reads the windows, but for the stacks of Tau, which section 21 counts in the same window (Cold is taken frozen as soon as a Cold proc is possible). So `c(A, m)` is at least
   B's hit in every step of a fight on the time grid that ends by A seconds and by m pulls. For A of 8 seconds or more the windows are whole, and m is what limits them.
2. **One kill** (6.5). For any weights and any ceiling that is at least the hit of every step of fight k: `cost - undone <= C_k (M + U + V T_k)`. `C_k = N_k + f_B tol(T_k)` is at least the pulls credited to the kill, M is the most of the direct
   hit, U the sum of the most of each timing class, V the most of the Heat a second.
3. **The last step** ends at most `tol(T_k)` after the kill (appendix B, L5). So every step of fight k ends by `T_k + tol(T_k)`, with at most `N_k + f_B tol(T_k)` pulls fired.
4. **The grid.** A fight reaches the settled rest at 173.35 s less B's own idle time at the earliest. That idle time is at most `idle`: the reload is longest at the least reload speed, the spool-up with the largest magazine and the lowest fire rate.
   So a fight shorter than `173 - idle` stays on the grid.

A run's fights differ in their on-kill stacks. A fight that outlasts the timer of its stacks is priced a second time at their mean, and the run counts that second fight. Both are fights of B at stacks between none and the caps, which is
what "every state" in fact 1 covers.

Now some fight j has `T_j <= S / K`. It is on the grid, fires at most `P(S / K)` pulls, so `C_j <= n`, and its steps end by T with at most `n` pulls fired. So `c'` is at least the hit of each of its steps.

- (a) By fact 2, `cost - undone <= n (M + U + V max(heatSeconds, T))`.
- (b) This is claim 2 of appendix B with the leaf's numbers. It needs one number that sections 7 to 21 do not prove: what one pull's procs of a status deal in **one tick**. The leaf's entry is
  `(natural + always)(average x raw + plus) + onCrits (onCrit x raw + plus)`: term by term the class sum of 7.9 without the tick count, and without its limit to the best status of a class. Each factor is at least B's by 7.9.
  `plus` pays for the +1 of a merged tick (Heat and Gas): a proc adds at most `6 x duration` of them over `max(1, floor(6 x duration))` ticks, which is under 2 a tick. The rest rises with the trigger and the time. `ticks_e` is taken at the longest
  duration, and `tickSecondsBy` at least covers L4's tick-seconds of fight j, since `I` is at least B's integral, and for Heat the upper end of the integral moves at least as fast with T as the lower one. L5's tolerance is in the seconds, the pulls and the tick-seconds; for Blast, which counts four times,
  `tol` is four times what L5 needs. So `cannotKill` compares both sides of claim 2's inequality, for weights that may be any. QED

**The fight with the fewest pulls** (`fewestPullsTooLong`). Asked when `S + idle < 173` and the trigger stops at least once in S seconds, `P(S) < f S (1 - 1e-12)`. `n = (P(S) + K f tol(S)) / K` (`creditedPulls` over K) and
`c' = c(S + tol(S), n + f tol(S))`. True when `fewestPulls(c', 1, S + tol(S)) > n`.

**Claim.** The same: if it is true, the run of every build of the order takes more than S seconds.

*Proof.* Let B, `S_B <= S`, `T_k` and `N_k` be as above. All pulls of the run are fired within S seconds, so by fact 1 the `N_k` add up to at most `P(S)`. By fact 2 kill k is credited with at most `C_k = N_k + f_B tol(T_k)` pulls. `tol` rises with its argument, so the
`C_k` add up to at most `P(S) + K f tol(S) = K n`, and some fight j has `C_j <= n`. It lasts at most S seconds, so it is on the grid (fact 4). Its steps end by `S + tol(S)` with at most `n + f tol(S)` pulls fired (fact 3), so `c'` is at least the hit of each of them (fact 1).
By fact 2 `cost - undone <= n (M + U + V max(heatSeconds, S + tol(S)))`, so the fewest pulls are at most n. QED

*Its Heat counts for the whole run.* Fight j has few pulls, but it need not be a short one. With Heat for `S / K` seconds the question is wrong. By hand: two kills of 1,058 health; 2.4 pulls a second, a magazine of 20, a reload of 11.67 s; a pull deals 379.2 once more than ten pulls of its fight are in
the status window and nothing before, and its Heat ticks for 10 a second until the kill. The first fight kills with 12 pulls in 5 s, the second with the 8 left in 15 s, by Heat over the reload. The run takes 20 s, and the sharper form says it cannot. No build of the game is known to show it, and random
builds do not find it, so the test is this model.

*A trigger that never stops* fires the same pulls in every fight of one length, and the shortest fight says at least as much. Leaving a question out is never wrong. So nothing changes for melee weapons.

*A beam's half round a tick* is in `F`'s ammo cost, which `P` reads. A weapon that never waits has its equal fights walked once and counted K times: the run is still K fights of `S_B` seconds together.

**Where they are asked.** Time to kill and kills a minute (`makeRunBound`). The claims are about the seconds of the kills:

- **dps** turns a floor into seconds in a way that only holds for runs that kill (section 18), and `makeFightLimit` has no kill test. Without one it is wrong: Sonicor with a -98.9% Impact riven and Pathogen Rounds against a level 1 Treasurer reports 276.9 dps and never kills,
  and a dps half as high would be ruled out.
- **Groups** count longer than their kills, and all-rounder sets add up budgets. Neither is wired. The riven picker, the step simulation and missions do not use it.

**Checked** on 773,150 questions about 55,225 random slot orders (three runs of melee weapons, one of all weapons; one of the melee runs against shielded enemies only, one with Eclipse in most plans and one of Sensate Strike, Heat, Cold, Condition Overload and on-kill mods forced into most sets), at 0.3 to 3 times the real run. 185,435 were answered "too slow", none of them for a
run that fits. The closest limit was 0.999 of its run. That was with the other question asked as well. On the code as it is now, 224,406 more questions about melee weapons: 57,227 answered "too slow", none wrong.
With both questions asked for guns too (2026-12-31): random plans of all weapons through `makeRunBound`, for time to kill and kills a minute, one of three runs on guns only. 584,770 questions at times the real run fits, none answered "too slow"; 118,101 refusals at times it does not fit.
Tests: `tests/leaf-ceiling-fights.test.ts` (the question by hand), `tests/leaf-fight-limit.test.ts` (real runs, and one tick of each status against the build's own), `tests/leaf-fight-limit-walk.test.ts`.

#### 23. A group run is asked about its kills' share of the seconds

`group-share.ts` (`clearsOfKill`, `killShare`), `damage.ts` `runCeiling` and `fightRun`. For the group objective `HitOptions.giveUpSeconds` are the seconds of the clears. The engine asked its own limits whether the **kills** left
fit in the seconds the **clears** have left. That is valid, since a clear is never shorter than its kill (section 16, claim 1), but for a build that spreads nothing it allows five times too much. The leaf ceiling has counted such an order as five kills since
section 16. This section does the same for the limits of a resolved build.

**The rule.** Let `n` be `targets` rounded down, `capped` the build at its on-kill caps (`cappedBuild`), and `hit` the hit of `pullCeiling`, with every status at the most stacks it can reach. `clears = n` when all of these hold, else `clears = 1` and nothing changes:

- `n >= 2`, and the enemy has health;
- `capped` has no kitgun zone, no Exodia Force, no overspheres and no Secondary Irradiate (`hasExtras`);
- `debilitateChance` of `capped` is 0;
- `hit` has no status entry of Electricity, Gas or Blast (`SPREAD_TYPES`).

With `clears = n` the run limit, the two bounds from one fight (appendix B) and the seconds one fight may take are asked with `share(s) = s / n x (1 + 1e-9)` in place of `s`.

**Claim.** Take a run of `K >= 2` kills that is the build's score (`pricedOnce`) and a limit of `S` seconds. If the rule gives the run up, the run priced to its end takes more than `S` seconds of clears.

*Proof.* A clear is at least its kill, so a fight of more than `S` seconds makes the run's clears take more than `S` by itself. Only fights of at most `S` seconds are left to look at, and for those the ceiling's hit has every status
at the most stacks it can reach. The rest leans on A2 of appendix A, and on the limits themselves being right for the seconds they are asked with: `formulas.md` section 14 for the run limit, appendix B for the two bounds.

1. **No fight has a proc of Electricity, Gas or Blast.** Every fight, every second pricing at mean stacks and every clear is priced on the build at some stacks `s` between none and the caps. The steady state of a step changes crit chance, crit multiplier and status
   chance only. `fixedDot` makes an entry for a type in three cases:
   - *The type has a share of the damage.* The shares are the same at every `s` (A2), so the ceiling's hit has the entry too.
   - *A guaranteed proc of the type.* The list is the same at every `s` (A2). A proc that needs a crit has a rate above 0 only when the crit chance is above 0, and the ceiling's crit chance is at least that of any step of a fight of at most `S` seconds. So `hit` has to be the one asked with `S`, not with a kill's share of it.
   - *An arcane adds a rate* (`arcaneProcRates`). Encumber and Scourge add a rate to all 13 statuses at once or to none. When a step has them the ceiling's hit has them too, with an entry each for Electricity, Gas and Blast. Debilitate adds nothing when `debilitateChance` is 0. The stacks move none of the three (`FIXED_BY_STACKS`). The follow-ups add Cold, Corrosive
     and Heat only. What an Impact proc adds (`impactProcs`) is the same list at every `s`, and it needs an Impact proc, which the first two cases carry to the caps.
2. **Every clear is exactly `n` kills.** By 1 the chain rate of every step is an empty sum and there is no Blast. In `groupClear` the overspheres, the zone and Exodia Force are 0: they come from the weapon and the arcanes, and no on-kill effect adds to them (F1 of appendix A lists what those add to), so what the caps do not have no fight has. So nothing is carried over,
   and `groupWork` adds `n` times the number 1. The clear is `n x T` for a kill of `T` seconds, rounded once.
3. **What a yes says.** The limits prove that the `m` kills left take more than `t` seconds of kill time together. One fight is stopped only when it is proven to take more than the seconds it was given. The rule changes the seconds they are asked with, not the
   limits. `share(s) <= s`, and the seconds left only fall during a run, so each ceiling is asked for no more than it was made for.
4. **The run.** Say it is given up with `m` kills left, after clears of `C` seconds. By 3 the kills left take more than `(S - C) / n x (1 + 1e-9)` seconds, so by 2 their clears take more than `(S - C)(1 + 1e-9)`, but for rounding. Together with `C` that is more than `S`. Before the first
   fight it is the same with `C = 0`, and for one fight that is stopped inside with that fight alone.
5. **Rounding.** The 1e-9 of `share` covers its division and the product of 2, on the seconds left. The sum of at most 100 clears loses less than 3e-14 of the total. That is covered as for time to kill, by the 1e-9 that `secondsAllowed` adds to `S`. QED

**Why each condition is there.**

- *Health.* Against an enemy without health there is no clear (`multiTarget` gives null), and the run counts the seconds of its kills. Without the condition the attack below refused runs that fit.
- *The zone, Exodia Force, overspheres.* Step 2 needs them. Each has a run in the tests that would be given up wrongly without it.
- *Secondary Irradiate.* It only raises the group's damage per second, so the rule would hold with it. It is left out because `hasExtras` is one list for the group and the mission room.
- *Debilitate.* No run was found that needs it: when it adds Electricity in a fight, the ceiling's hit has the entry as well, but for the rounding of `atLeastTen`. Leaving it out needs no argument about rounding. The price is that a search with Primary Debilitate does not get the rule.
- *`pricedOnce`.* A build with a reload buff prices a run to settle the buff's share, and then another. A limit on the first changes what it settles on. With a limit passed directly, Cyngas with Exodia Epidemic was given up at 1.01 times its real seconds, with the old
  code as well. `makePricer` and the quick search check `pricedOnce` first; `HitOptions.giveUpSeconds` now says that it is needed.

**One weak spot of A2, and why it does not matter here.** `quantizeDamage` rounds each type to 1/32 of the base damage. A type at exactly half a step could round to nothing at one stack count and to a whole step at another, by float noise alone. That needs a share of 1/64. A test
checks that no weapon, zaw or kitgun deals a share of Electricity, Gas or Blast that is above 0 and under 1/32. The elemental mods add at least 2.5% a rank (in today's data), and the mods that convert damage take 20% each, so even two of them leave more than 1/64. A new weapon
with such a small share fails the test.

**Checked.** Random builds in five runs, zaws, kitguns and exalted weapons (Corecracker) among them: 4,801 builds that kill, their runs asked with 28,776 limits from 1.00000001 to 2 times their real seconds. None was given up, and every one had the same bits as without a limit. 2,375 of the builds counted as
spreading nothing, and each cleared its groups in exactly `n` kills, also in 2,200 single fights at random on-kill stacks. The same attack does find runs that fit and are given up when the overspheres, the zone, Exodia Force or the health are not looked for. Tests: `tests/group-share.test.ts` (the conditions, and every weapon and arcane against its real clear), `tests/group-run-limit.test.ts` (runs just above and just below their real clears, on builds that spread nothing and on each way to spread),
`tests/group-run-limit-walk.test.ts` (whole searches). Faults put in on purpose, each caught by a test: one kill too many, the share taken without a group, each of the three types not looked for, an enemy without health not looked for, the share
rounded down by 0.1% and by 1e-9, each of the four extras and Debilitate not looked for, the rule for every build and for none, and the ceiling's conditions on the on-kill stacks left out.

**Not covered.** Builds that spread keep the limits of one kill here; section 24 has the limit on what they can spread. The step simulation and missions do not use the rule.

#### 24. A group run that spreads is given up by what each clear takes at least

`group-share.ts` (`spreadPerPull`), `damage.ts` (`fewestClearSeconds`, `runCeiling`), and `leaf-ceiling-seconds.ts` (`fewestGroupSeconds`) unchanged. A build that spreads damage kept the limits of one kill in section 23: a clear is never shorter than its kill. For many builds that is far too little.
Tonkor's Blast takes so little from the neighbours that a clear is still worth 4.9 of 5 kills. Section 19 has asked the leaf ceiling how much one pull can spread. This section asks the same of a resolved build, with the numbers of its own hit.

**The rule.** Take a run of `K >= 2` kills with a limit of `S` group seconds. Let `n` be `targets` rounded down, `capped` the build at its on-kill caps (`cappedBuild`), and `hit` and `p` the hit and the pulls a second of `pullCeiling`, asked with `S`. The rule needs all of these, else it claims nothing:

- `clears = 1` in section 23, so the build may spread, or has Secondary Irradiate;
- `n >= 2`, and the enemy has health;
- `capped` has no kitgun zone, no Exodia Force and no overspheres (`spreadsByItself`);
- `debilitateChance` of `capped` is 0.

What one pull spreads at most (`SpreadCeiling`), with `e` the status entries of `hit`:

    chain      = sum over Electricity and Gas of e.dps / p
    tick       = sum over Electricity and Gas of e.dps / (p x e.ticks)
    burst      = 10 x e.dps / p             for Blast (a burst deals 300%, a proc 30%)
    blastProcs = e.procsPerSecond / p       for Blast
    fuse       = 1.5 x (1 + max(-0.9, Status Duration bonus))

`least` is `fewestGroupSeconds` of section 19 for one kill, `n` enemies and the limit `S`, with these numbers, the ceiling `most` of the hit, the run's trigger from a full magazine (`fresh`), and `idleMost` = its spool-up + its reload. It is worked out once a run, and only when the limits on the kills do not
answer. Before the first fight (`m = K`, `s = S`) and after each kill (`m` kills left, `s` seconds left) the run is given up when `m x least > s`.

**Claim.** Take a run of `K >= 2` kills that is the build's score (`pricedOnce`) and a limit of `S` seconds. If the rule gives the run up, the run priced to its end has a fight that does not kill, or its clears take more than `S` seconds.

*Proof.* Section 19 needs three things of the numbers it is fed: a trigger that fires no less than the fight's, a ceiling on what a pull deals, and a ceiling on what a pull spreads. Each is shown here for a resolved build. Its arithmetic (lemmas S1 and S3, claim G) then holds as it stands. Fight `k` takes `T_k` seconds,
carries `c_k`, and its clear is `G_k = T_k x w(c_k)`.

1. **What a fight is priced on.** Every fight, also one priced again at its mean stacks, is priced on the build at some stacks `s` between none and the caps, whole or not, from some point of the magazine. By A2 of appendix A the fire rate, magazine, reload, spool-up, Status Duration and ammo cost are the same at every `s`. So there is one
   trigger, one `p`, one number of ticks for each status and one fuse.
2. **The trigger.** `fresh` is that trigger from a full magazine. No window of the fight's seconds holds more pulls than the same window from a full magazine (L1 of appendix B). `idleMost` is its silence exactly, so a fight that leaves the time grid takes at least `173 - idleMost` seconds.
3. **The five numbers are ceilings**, for every step of a fight of at most `S` seconds. For such a step A1 holds, since the ceiling was asked with `S`.
   - *Which entries.* A step has an entry of Electricity, Gas or Blast only from a share of the damage, a guaranteed proc, or the rate of Encumber or Scourge. By step 1 of section 23, read for one type, the ceiling's hit then has the entry too, with at least the step's rate (L3 of appendix A).
   - *`chain` and `tick`.* Before the share of its ticks that land in the step, an entry deals at most the ceiling's `e.dps` (A1). That share is the mean over the step of the pulls in the status's window over `p x ticks`, times a beam ramp of at most 1 (F4). So over the fight a status deals at most `e.dps / (p x ticks)` times its tick-seconds,
     and those are at most `min(pulls x ticks, PI_0(T))` (L4, L1). Summed over the two, that is at most `min(chain x pulls, tick x PI_0(T))`: a sum of minima is at most the minimum of the sums.
   - *`burst`.* Each step books `procs a second x seconds x 10 x damage a proc x beam`. The damage a proc is `dps / procsPerSecond` of before the share. So a step of `q` pulls adds at most `q x burst`. The pending stacks are the procs of the pulls in the last fuse, at least one pull's, so they deal at most `burst` times those pulls.
   - *`blastProcs` and `fuse`.* The stacks that decide between the two are `procsPerSecond / p` times the pulls of the last fuse. The first is at most the ceiling's, the second at most `P_0(fuse)`.
4. **What a kill carries.** `capped` has no zone, no Exodia Force and no overspheres, and no on-kill effect adds one (section 23, step 2). So `carried` in `groupClear` is only the chain and the Blast over the health, as section 19 has it. With 2 and 3, lemma S1 holds: a fight that kills in at most `T <= S` seconds on the grid has `c_k <= C(T)`.
5. **No kill is shorter.** `most` is the run limit's own ceiling. Lemma S3 with it is the run limit of `formulas.md` section 14 for one kill.
6. **One clear.** With 2 to 5, claim G of section 19 for one kill says: every fight of at most `S` seconds that kills has `G_k >= least`, on the grid or off it. One edge: the step that kills is priced for up to 1e-6 of its length past the kill, so its status windows can reach past `S`. Strictly this holds for fights of at most `S - killSlack(S)` seconds (4e-6 of the longest step).
7. **The run.** Say the rule answers with `m` kills and `s` seconds left, and the `m` fights all kill. If one of them takes more than `s` seconds, its clear does too. Else each takes at most `s <= S` seconds, and by 6 the clears left take at least `m x least > s`. With the clears so far that is more than `S`. Before the first fight it is the same with `s = S`. A fight inside the edge of step 6 clears in at least its own seconds, so the run fits only if all its other fights together take less than `killSlack(S)`. That one case is not proven: a kill that takes the whole limit beside kills of a few microseconds in all. The limits of sections 14 and 23 read the same ceiling and have the same edge.
8. **Rounding.** `fewestGroupSeconds` takes 1e-9 off its answer and adds 1e-9 to what a kill carries. The five numbers add two divisions and a sum of two each, one product and one subtraction, all below 1e-14. `secondsAllowed` adds 1e-9 to `S` for the sum of the clears, as in section 23. QED

**Why each condition is there.**

- *The zone, Exodia Force, overspheres.* They hurt the neighbours without a proc, so step 4 is false with them. Without the condition runs that fit are given up; the tests have one for each.
- *Fights off the time grid.* Past its 48 steps a fight books the rate of its last step through its reloads, so it can carry more than its pulls. Section 19 counts such a fight as `173 - idleMost` seconds and nothing else. The test has a gun with a reload of a minute that needs it.
- *The build at the caps.* The first kills of a run are slower and spread less than the later ones. A ceiling from the run's first build gives up runs that fit.
- *Debilitate.* No run is known that needs it refused. As in section 23, the proof then needs nothing about the rounding of `atLeastTen`.
- *Health.* Without health there is no clear. `mostCarried` then answers 1 and `least` is the shortest kill, which would still be right. The condition keeps the claim to what it says.
- *Secondary Irradiate is allowed.* `groupClear` reads it for the group's damage per second only. Section 23 refuses it because its list is shared with the mission room.

**Checked.** Random builds in seven runs, aimed at tough targets, melee, on-kill stacks, Debilitate and the extras among them: 4,189 runs that spread, asked with 20,945 limits from just above their real seconds upward. None was given up and none changed a bit, and none of their 37,883 fights cleared in less than `least` (closest: 0.9999 of the clear). A second reader wrote an attack of their own: 34,087 runs, 204,522 limits and 1,017,988 fights, 0 wrong. Every deliberate break of the rule was caught, by a refused run that fits or by a fight below `least`.

**Not covered.** Weapons whose fire rate rises with on-kill stacks are in section 25. The step simulation and missions do not use the rule.

#### 25. Runs whose fire rate rises with on-kill stacks

`damage.ts` (`atFullStacks` with `faster`, `firesFaster`, `runCeiling`, `oneFightTooLong`, `fewestRunSeconds`). Berserker Fury adds Attack Speed for each kill. The fire rate is a field that stacks must leave alone (A2 of appendix A), so a resolved build with the mod had no limit at all. The leaf ceiling has followed the mod since 7.15.
This section gives the resolved build its limits back, for a trigger that is never idle.

**The rule.** `cappedBuild` may be asked with `faster`. The stacks may then also raise the fire rate, when all of these hold:

- at no stacks and at the caps the reload and the spool-up take 0 s and there is no beam ramp (`neverIdle`);
- the fire rate at the caps is at least that at no stacks (which is above 0: `MIN_FIRE_RATE`);
- the build has no Secondary Enervate (`enervated`).

Everything else A2 asks for stays. The run limit, the two limits from one fight, `fewestRunSeconds` and the clears of section 24 then count the pulls with the trigger of the caps. For any other build this is the run's own trigger, so nothing changes. The room bound and the step simulation do not ask with `faster`, and still claim nothing.

**Why the trigger of the caps.** The ceiling is one hit at the caps, divided by its pulls a second. For a slower trigger that is *not* a ceiling per pull. Ten stacks of Gas deal the same damage a second at any fire rate, so a slower trigger deals more Gas with each pull. The merged tick of Heat and Gas does the same. What holds is the ceiling per *second*.
So let a *virtual pull* be `1 / f_max` seconds of a fight, with `f_max` the fire rate at the caps. A ceiling per pull times virtual pulls is a rate per second times seconds. Counting the run's own pulls instead gives up runs that fit.

**Claim.** Take a run that is the build's score (`pricedOnce`), with `cappedBuild(input, true)` not null. (a) When `runTooLong`, `oneFightTooLong` or the clears of section 24 say yes with `m` kills and `s` seconds left, those kills or clears take more than `s` seconds. (b) `fewestRunSeconds` is not above the seconds of the run's kills.

*Proof.* Fight `k` is priced on the build at stacks `s_k`, with fire rate `f_k`, and takes `T_k` seconds.

1. **The build between its ends.** The proof of A2 holds for every field but the fire rate. That one is a sum over the stacks times factors that are not negative, or locked. Every on-kill value is above 0 (F1). So it does not fall along the stacks, and `f_k <= f_max`, also at a mean of stacks. What else reads the modded fire rate: the spool-up (0 at both ends), Primary Plated Round (raises damage with it, a field compared at both ends),
   Secondary Enervate (refused), and the Impact procs, whose chance doubles below 2.5 pulls a second. `sameProcs` compares those at both ends, and the fire rate moves one way in between, so a run that crosses 2.5 is refused.
2. **Pulls.** A trigger that is never idle fires `f x seconds` pulls from any phase (7.15, N1 and N2). So fight `k` fires `f_k T_k <= f_max T_k` pulls, its virtual pulls. The seconds it fires in a window are the window, at any fire rate: `firedWithin(t, life) = min(t, life)`.
3. **Each rate per second is at most the ceiling's.** Go through the lemmas of appendix A for a step of fight `k`.
   - Crit and the damage of one pull do not read the fire rate (L1, L5). Direct damage a second is that times `f_k <= f_max`.
   - Every proc rate a second rises with the pulls a second (L3). The windows are the same seconds for both triggers, by 2. So the stacks are at most the ceiling's (L2, L4).
   - The damage a second of a status (L6) is its rate up to ten stacks of Gas and constant past them, plus the merged tick, which rises with the rate. So it does not fall when the rate rises.
   - The share of its ticks that land by a step is `firedWithin / ticks`, the same for both. For Heat the damage is `dps x stacks / (procs x ticks)` with `stacks <= procs x t`, so at most `dps x t / ticks`.
4. **The run limit and the shortest fight.** Section 14 of `formulas.md` and claim 2 of appendix B use the trigger in two places: the step rates are held against it, and the pulls fired are counted with it. With virtual pulls, 3 gives the first and 2 the second. The step that kills may fire `f_k x tol` pulls more, and the limits grant `f_max x tol`.
5. **The fight with the fewest pulls** (claim 1 of appendix B). Read it in virtual pulls. The fight with the fewest is then the shortest one, with at most `n = f_max S / K` plus the tolerance. Its real pulls are fewer, so the procs of `n` pulls are at least its procs. Its ticks take at most `n x ticks` virtual tick-seconds, and its Heat at most `n x S`. The inequality of claim 1 stands.
6. **The clears of section 24.** `chain` and `tick` are ceilings per second, by 3, written per pull of the caps' trigger. `burst` and `blastProcs` are ceilings per pull at any fire rate: a proc's damage and the procs of one pull do not read it. They have to be, because the last fuse counts for at least one whole pull. The pulls of a fuse are at most `f_max x fuse`. So steps 3 to 7 of section 24 hold with the trigger of the caps.
   `fewestClearSeconds` reads the trigger from the build its ceiling was made for, so the two cannot differ.
7. **`fewestRunSeconds`** looks for the time where the inequality of the run limit stops holding, and returns a point where it holds. That is 4. QED

**Why each condition is there.**

- *Never idle.* With a reload step 2 is false. A Gorgon with Gorgon Frenzy at 12.5 shots a second fires through a window of 7.2 s; at 16.25 its magazine is empty after 5.5 s. Counted in seconds of its own mean rate the slower one has 12.2 s in that window, the faster one 10.3 s. So a status of the slower trigger can tick more than the caps grant. No run was found that is given up wrongly because of it. The test therefore holds the lemma itself, and a gun with a reload has to stay without a limit.
- *No beam ramp.* A held trigger's ticks also depend on how long it has fired. The proof does not look at that.
- *A fire rate that does not fall.* All of today's on-kill effects raise it. This guards against a change in the data.
- *Secondary Enervate.* Its crit chance reads the hits a second, and can peak between two fire rates. No weapon of the game can have it together with such a mod today; the test makes one.

**Checked.** Random melee builds with an on-kill fire rate, on the code as merged, most of them in a group: 1,547 runs asked with 7,735 limits from just above their real seconds upward. None was given up and none changed a bit. `fewestRunSeconds` was never above a run, and none of 10,908 fights dealt more a second than the ceiling. 185 dealt more *per pull*, which is why the pulls are counted with the trigger of the caps. A second reader found no fault, and attacked it with 60,800 limits of their own, 0 wrong.

**Not covered.** Triggers that reload, spool up or ramp up while kills change their fire rate (Gorgon Frenzy). The room bound and the step simulation.

#### 26. Extra hits (#449)

`leaf-ceiling-case.ts` (`wholeHit`, `directCeiling`, `moreOfExtras`). Toxic Lash, Xata's Whisper and Resupply add a hit of a share `x` of every hit, of one type `e` (`dot.ts` `extraHitDamage`, `procWorth`).

**Claim.** With these terms the claim of section 14 holds for a base with any number of extra hits.

*Proof.* `x` and `e` come from the base alone: no mod changes Ability Strength, the weapon or the picked element. Xata's `x` also takes `bodyPart`, which reads the hit zone, the head's share and weak point pools; mods on those are refused or are constants of the base.

1. **The hit.** `projectileTotal` is the sum of the rounded types and the flat damage. `wholeHit` takes every type at its most, half a rounding step more, times the largest damage bonuses, plus the flat damage at its most. So it is at least `projectileTotal`. The extra hit is `x` of that times the faction bonus, which is at its most too, and lands like the hit's own damage of type `e`: same crit, location, multishot, armour and statuses. So it is added to the sums that are multiplied by those.
2. **The least damage of a type.** Each type deals at least 1 a pellet to armour. The extra hit shares the floor of its type when the hit has the type. When not, it is one type more, which `types` counts.
3. **Toxin past shields** goes into `bypass`, and the ticks then may all land on health, as when the hit has Toxin.
4. **The ticks.** A guaranteed proc of an extra hit ticks for `(x * projectileTotal * f^2 + one) * scale` instead of `(seed * f + one) * scale`. `always` counts the proc with the weapon's seed, `more` adds the difference with `wholeHit` for `projectileTotal`. The two together are the product of the proc's own numbers, each at its most, also when the difference is below 0.
5. **Statuses.** The procs count in `forced` for the stacks, and the types in `marks` for the per-status bonuses. Xata's Void has neither ticks nor stacks that raise damage.
6. **The least.** `killsAtLeast` and the shares of the status rolls take the hit without extra hits. The shares do not read them, and for a kill they only add damage. QED

**Checked.** `tests/extra-hits-limits.test.ts`: random builds with one, two and three extra hits against their own numbers, and pruned against full walks for ttk and group.

## Appendix D. The room bound for mission searches

**State 2026-12-27: on in every mission search that prunes (#492, `roomBelow` in src/engine/pruning.ts), proven given the assumptions listed below. `prune: false` turns it off.**

Each step says **proven** (follows from the code named, given the assumptions listed), **measured** (checked on random cases
only) or **assumed**. History: the first version (2026-12-24) had a false Blast step (up to 13.3x) and three smaller gaps,
repaired the same day; the notes of that review are appendix H.

### The room bound: proof, step by step

#### Claim

`mostSteadyRoom(snapshot, build, scaled, options)` (src/engine/damage.ts) is at least the `mission.score` that
`hitEnemy(snapshot, build, scaled, { ...options, steadyStatus: true })` reports, whenever it is finite and the conditions of
`roomBelow` (pruning.ts) hold: `pricedOnce` and `killsAtAnyStacks`. The search multiplies the score by a tie-break of at most 1
(`objectiveValue`, bruteforce.ts) or uses it as it is (`hitScore`, search.ts), so a build with `mostSteadyRoom < floor` scores
below the floor.

#### Definitions (file and function)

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

#### Assumptions

- **A1 (proven in appendix A, given A2).** For every step of every fight of the run: its direct damage per pull on each layer,
  and for each status its `DotEntry` before `dotShareAt`, are at most those of the hit of `pullCeiling`. The room uses A1 in
  exactly these two forms: `weigh` (direct per layer, ticks by timing class, `PullCeiling.parts`, since main was merged) and
  `spreadCeilings` (one status's entry per pull). It uses no other form: nothing is read from a step's entry after `dotShareAt`
  except through the sum of the shares, which is at most `pulls / sustained` (appendix A, "Ticks of one status").
- **A2 (proven in appendix A, with one assumed case and two facts about today's data that tests pin).** The build at any
  on-kill stack count from none to the cap is at most the build at the caps. The room reads every fight off some curve of
  the run, and each curve is a fight at some count from 0 to the cap (`nextKillStacks`, `meanKillStacks`), so it needs
  nothing beyond the run bound here. The repair of #441 (a long fight falls below the stacks the run starts with, PR #442)
  is in `atFullStacks`, which `pullCeiling` calls for the room too: no room counterpart is needed. Before main was merged
  the branch did not have it: tests/room-bound-stacks.test.ts fails there (a room bound for Gorgon Frenzy counted on, and for
  Secondary Enervate beside Galvanized Diffusion) and passes now.
- **A3 (enforced since the independent review of 2026-12-27).** A build that kills with no on-kill stacks kills with any
  (`killsAtAnyStacks`), at any pool scale. As first written this was false: with a crit multiplier of 0 (a riven with -150% Crit
  Damage) more status chance means more Puncture, a crit chance of 100% and no damage at all (Prisma Obex, Fury, Galvanized
  Elementalist, Melee Vortex, Kuva Guardian 139: kills at 0 stacks, never at 4). No such build had a room bound, but only today's
  data said so. `onlyAdds` (damage.ts) now gives none to a run whose crits are under 1x without stacks. Then no crit takes away, by A2 no
  stack lowers a field the hit reads, and every layer's rate at any count is at least the rate without stacks; whether a fight
  ends does not depend on the size of the pools, only on a rate above 0 on each layer. So no curve is a `LinearCurve` that never kills.
- **A4 (closed).** Gas: `pullCeiling` returns null for a build with a Gas proc that only a crit causes (`dilutesGasCrits`,
  appendix A, D1), and a test pins that no mod or arcane has one. Blast: nothing is diluted, the entry rises with every proc
  rate (appendix A, L6, `kept = 1`).
- **A5 (data).** Range falloff is at most 1: `falloffFactor` (build.ts) with `reduction` in [0, 1]. Checked: all 843 modes with
  a falloff in data/snapshot.json. A moving room counts every target at 1.
- **A6.** No test hook: `missionHook.radii`, `noAoe` and `setup.spots` change the room and are unknown to the bound.
- **A7 (not analysed).** Rounding: the headroom is `1 + 1e-6` on the score and on a pull's worth, and the checks below are
  tight to 1.000000 for Blast. No rounding error near 1e-6 was seen; none is proven impossible.

#### Steps

**1. Damage taken (proven).** `left` only ever falls (`spread`, `chain`, `Burns.pass`; no line adds to it). A killed enemy lost
1. The last target had `l <= 1` left when its fight began and lost `1 - l` before; `p = dealt / x` with `x = l / f`, so the
shots took `p l`; with burns `p = (burnt + shot) / l` capped under 1, and `1 - l + d >= d / l` for `d <= l <= 1`. Either way it
lost at least `p`. So `K + p <=` the health all enemies lost, which is at most what shots, spread, chains and burns delivered.

**2. One pull (proven given A1).** `weigh(most, tau, true)` gives layer weights `w` and a pull's worth
`a + b tau` in weighted damage for a fight of at most `tau` seconds (direct on the layer where it weighs most, the ticks of
each timing class likewise, Heat by the second). Weighted damage needed for `D` points is piecewise linear in `D` (Overguard,
then shields, then health), so `cost(D) / D` is least at 0+ or where a layer ends: the three prefixes of `mostPerPull`. With
Toxin past the shields the shields and the health empty in any mix; the cost is linear in both, so the least is at a corner:
shields only, health only (the target is then dead and the trace says `left = 0`: a whole enemy for `overguard + health`), or
both. Shields get the weight `w_health x health / pools` there, so the first points are not free. A kill may leave 0.1% of
the summed pools (`advance`): `leftUndone` comes off. Pools scaled by k scale every prefix and the 0.1% alike, so the worth of
a pull in unscaled enemies is the same against every knot; a scaled knot can only add damage attenuation, which takes away.
`mostPerPull` is uniformly Infinity or finite; `mostInLayout` returns Infinity for anything else (`known`).

**3. Between steps (proven; the two step lengths checked numerically).** At a trace point `t` the fight has fired at most
`P(t)` pulls: `pullsBy` from any phase is at most `r t`, and at most `s (t + i)` (a window of `n` cycles and a rest `q` fires
`n F + min(q, F)` seconds, and `min(q, F) <= F (q + i) / (F + i)` in both cases). Each pull was worth at most `v(tau)` for any
`tau >= t`. The room reads a straight line between two points `t_a < T <= t_b`; `P` is concave, so the line is under
`P(T) v(t_b)`. `t_b - t_a <= max(0.5, t_a / 8)` by `stepEnd`, hence `t_b <= T + longestStep(T)`, which `mostPerPull` uses.
The last point of a trace says `left = 0` where up to 0.1% may be left: with `leftUndone` off the cost that point satisfies
the same inequality, so the last chord does too. The kill point may book `KILL_STEP x r x step` pulls more (`killRoot`, as
#407): `KILL_STEPS` per fight. After 48 steps `run` books the rest as one segment; the grid is then past 173 s for every
Status Duration from 0.1x to 40x, with or without Heat's breaks (replica of `stepEnd`, scanned in steps of 0.3%), so no room
fight (at most 60 s) reads it. A fight whose settled rate cannot kill ends flat (`t = Infinity`): it reads less, not more.
Between knots the time is a mean of two knots' times, at least the smaller, and each knot satisfies the same; `dealtBy` is a
mean of two values that each do. So for every fight: `l <= f x (P(T) + credit) x v(T)`.
*Both allowances now have a test* (tests/room-bound-allowances.test.ts). `leftUndone` is needed by a real fight: a Braton
without statuses against 978.98 health ends on the grid point 4.78125 s with 0.05% left and reads 0.99999 of its ceiling;
without `leftUndone` that is 1.00099. `longestStep` is needed by the proof as written, and by no fight found: while the
trigger fires, a pull's Heat has ticked for half the fight on average, the ceiling counts all of it, and that gap is larger
than a step. The test pins the formula.

**4. Heat (proven).** `v(tau)` is valid for every fight of at most `tau` seconds, whatever its weights. `direct(share)` takes
the first grid length `T*` with `P(T*) v(T*) f >= 1` (or 60 s). A fight of `T <= T*` takes at most `P(T) v(T*) f`; a longer one
takes at most `1 <= P(T*) v(T*) f <= P(T) v(T*) f`. The binary search needs no monotony: it ends at 60 s or at a length where
the test held. A smaller envelope in this search (mutation M12: no idle seconds) only finds a longer `T*` and a looser bound:
it cannot make the bound wrong. A test pins the tighter value.

**5. Spread (repaired 2026-12-24; proven given A1).** A kill after `T` seconds takes `spreadAt(T) x f / health` off each live
enemy in a source's radius (`spread`); live enemies are among the spots spawned so far, and the bound counts all of those.
- *Electricity (3 m).* The trace adds `dps x dt` per step, and a step's dps is the settled dps times the share of its ticks'
  window that was fired (`dotShareAt`, exact mean over the step). Each pull is in the window for `ticks` seconds, so the sum is
  at most `pulls x dps / s`: `P(T) x perPull`. Beyond a trace the value is held (`along`), so reading between knots keeps it.
- *Blast (5 m).* **The first version was false.** `blastBy` extends the last step's proc rate from the last step to the second
  asked. Between knots the lower fight is asked past its own kill, across its reload: the room read up to 13.3x what
  `P(T) x 10 x perPull` allows (Baza Prime, 2 pulls a magazine, 5 s reload, read at 1.21x pools; 78 such asks in about 660,000).
  Now: `bursting <= r T x perPull x burst` always (a step's procs are its real pulls, the extension at most `r`), and
  `r T <= (r / s) P(T)`, so with knots the ceiling is `(r / s) x 10 x perPull`. Without knots a fight is asked past its own
  kill only when it kills in less than one pull's time, and then at `T = 1 / r`, where `r T = 1 <= P(T)`. `pending` is the
  pulls of the last fuse, at least one: at most `max(1, P(T))`, and `P(T) >= 1` for `T >= 1 / r` when a magazine holds a pull
  (`mostInLayout` returns Infinity otherwise). **Second gap:** with Gas in the build a burn can end a fight before `1 / r`
  (`diesAt` returns the burn-out time although `dead` is false there), and the kill still bursts one whole pull's stacks. Such
  a fight gets one pull's burst on top (`perFight`), once per fight. Burns only come from a Gas cloud here: the other sources
  of a burn (swings, Melee Influence, explosions) have no bound at all.
- *Gas (5.7 m, the largest cloud).* During the fight as Electricity: `P(T) x perPull`. **The cloud left behind (proven
  2026-12-27).** `linger` burns `stacks x gasTick x seconds` off each enemy in the cloud, with `stacks = min(10, q x fired)`,
  `q` the Gas procs per pull and `fired <= P(T)` (`cloudLeft`; `max(1, pulls) - 1` is 0 below one pull), and
  `seconds <= ticks - 1`. Write `A = procs x 6 x duration` (the stacks up at once, `active` in dot.ts) and
  `S = procs x ticks`; `ticks = max(1, floor(6 x duration))` (`dotTicks`), so `ticks <= 6 x duration` whenever a cloud is
  left at all (`ticks = 1` leaves none). `gasTick = dps / S x max(1, S / 10)` (`pullDamageOf`) and
  `dps = (c x raw x ticks x kept + plusOne) x toHealth` per proc rate, `kept = min(1, 10 / A)` (`dotEntry`).
  *Seeded part:* per stack and tick it is `c x raw x toHealth x min(1, 10 / A) x max(1, S / 10) <= c x raw x toHealth`, because
  `S <= A`. The ceiling allows `perPull x max(1, S' / 10)` a pull with `S' = procs' x max(ticks, 6 x duration) >= A'`, and
  `kept' x max(1, S' / 10) >= 1`, so it is at least `q' x c' x raw' x toHealth' x ticks` a pull: more than
  `q x c x raw x toHealth x (ticks - 1)`, each primed factor being the ceiling's (A1, L3, L4).
  *The +1:* per stack and tick `(1 - exp(-A)) x scale x toHealth x max(1 / S, 1 / 10)`, and `(1 - exp(-A)) / S <= A / S =
  6 x duration / ticks`. The ceiling's term is `q' x tickDamage' x (ticks - 1) x max(6 x duration / ticks, 1 / 10)` a pull, and
  `tickDamage' = (seed + 1) x scale' x toHealth' >= scale x toHealth`. The settled procs against the procs halfway through the
  fight (Tau) do not matter here: both are at most the ceiling's. Measured: at most 0.55 of the ceiling.
- *Chain.* `chain` takes `spent = target.left` (after burns: what the shots took) times a fixed sum over the enemies in the
  sphere and the links: every enemy in the sphere takes `edge` and starts a chain of its own, as the target does. `chained` is
  that sum with every hop finding an enemy: `sphere + (1 + sphere) x hops`.

**6. All fights (proven).** Charge fight j with `c_j = P(T_j) + credit`. Its target loses at most `min(1, c_j x own)` to shots
(3, 4), the others `c_j x spread` (5) and the chain's multiple. The fights do not overlap and end by 60 s, so
`sum c_j <= min(60 r, s (60 + n i)) + n x credit` for n fights (`charged`): the room picks each fight's curve by the nearest
phase, and a curve that began on a full magazine is found again after every short kill, so each fight may skip one reload.
Every enemy is fought at most once (a fight ends with its target dead or with the run). The best that can be done with that
many pulls is the fractional knapsack of `taken`: each target at `own (1 + chain) + spread` for `1 / own` pulls, the rest at
the best spread alone, and `fights x perFight` on top.

**7. How many enemies (proven).** Assume the room makes N kills or more. Up to and including the event of its N-th kill only
spots `0 ... count + N - 2` have spawned, at most N + 1 fights have begun, and all damage went to those spots, so it is at most
`taken(N, charged(N + 1), N + 1)`. If that is below N, there is a contradiction. Then `K <= floor(most)`, fights
`<= floor(most) + 1`, the spots that ever spawn are among the first `count + K`, and the sum is repeated; each round holds
alone. Past 512 nothing is said, so the 20,000 cap is never reached. `respawn: null`: nothing is said unless the sum stays
under the count, so the room is not emptied.

**8. The score (proven, rounding aside: A7).** `score <= (K + p)(1 + 1e-4)`; the mean of the layouts; at least `1 / layouts`;
a room without a kill scores less than its rate.

#### Covered and excluded

Covered: steady rooms (`steadyStatus`, no simulation) of guns without explosions, standing or moving, with range falloff,
Electricity, Gas, Blast, chaining beams, on-kill stacks (A2), any count, pack, respawn delay and layouts.

Excluded, and where the code falls back to no bound:

| Case | Where |
|---|---|
| Melee swings, Melee Influence, explosions, Exodia Force, residual zones, overspheres, Secondary Irradiate | `steadyRoomCeiling` returns null (`swingOf`, `build.influence`, `explosionsOf`, `hasExtras`: the same four fields `extrasOf` reads) |
| Attenuation, crit under 1x with on-kill stacks, non-crit bonus, a Gas proc only a crit causes, on-kill stacks that touch more than A2 allows | `pullCeiling` returns null |
| Simulated and plain rooms | `makePricer`: only `mode === 'steady'`; `ModSearch.prunes` is set only with `request.simulate`, which is what sets `steadyStatus` there |
| Timed buffs (`blendRoom`), ammo buffs, reload buffs, arcane build-up not earned by kills | `pricedOnce` |
| A fight that never ends | `killsAtAnyStacks` (A3) |
| A room that can be emptied, more than 512 kills, a magazine of less than one pull, an unknown pull worth | `mostInLayout` returns Infinity |

#### Tests

- tests/room-bound.test.ts: the sum on hand-made ceilings, real rooms against their bound, the excluded cases, `roomBelow`.
- tests/room-bound-steps.test.ts: steps 3 and 5 on seven builds, as the room asks its curves (any scale, phase, health left).
- tests/room-bound-allowances.test.ts (2026-12-27): one test per allowance that no check caught before (below).
- tests/room-bound-stacks.test.ts (2026-12-27): A2 for the room.

#### Deliberate breaks (mutations)

18 on 2026-12-24, 11 caught by the fast tests. The seven that survived, and what catches them now:

| Break | Caught by |
|---|---|
| M1, no longest step in `mostPerPull` | "Heat counts to the end of the step a fight is read in": pins the formula; no fight needs it (step 3) |
| M2, a kill leaves nothing undone | "a real fight that ends with 0.05% of its health left is still under the bound", and a pin of the formula |
| M10, Electricity halved; M16, direct at the shortest length | the random attack, within 15 CPU seconds (2026-12-24) |
| M12, envelope without idle seconds | "the fight just long enough to kill is found with the reload it may skip": only makes the bound looser (step 4) |
| M13, enemies in the chain's sphere start no chains | "a chain: every enemy in the damage sphere starts a chain of its own": a room of 90 kills against a sum of 89.7 |
| M15, spread radius 10% short | "spread: an enemy exactly at the radius is in it": a room of 3.07 against a sum of 2.07 |

Each of the five new tests was run against a copy of the tree with its break applied and fails there.

#### Attacks (measured)

2026-12-27, on the merged branch, one thread, CPU seconds as budget. Scripts: local notes (wfcalc-research-notes/mission), plus
`synth.ts` and `rooms.ts` written for this pass.

- **Hand-made rooms** (`synth.ts`): fights that meet steps 2 to 5 with equality (every pull takes exactly `d` of its target
  and spreads exactly what the ceiling allows; any magazine, reload, phase, falloff, reach, pack, respawn, chain, Gas cloud,
  moving or standing). This is the check of steps 6 to 8 that real rooms cannot give: a real room with spread kills stays
  under 0.8 of its bound. 10,800 rooms with a bound, 2,316 of them with spread kills, none over; highest 0.999999, with
  spread kills 0.999997 (chains) and 0.97 (statuses). Teeth: the same attack breaks M11 (no idle seconds per fight) within
  20 CPU seconds, by up to 24x. It did not break M13 or M15 in 20 CPU seconds: those have a test each instead.
- **Whole real rooms** (`rooms.ts`, kinds spread, gasblast, elec, blast, chain, falloff, stacks): 7,842 rooms with a bound, 551
  with spread kills, none over; highest 0.99999, with spread kills 0.80.
- **Steps on real fights** (`attack.ts`, seeds 11 and 12, kinds spread, all, falloff, gasblast): 5,265 builds with a claim and
  3,010 rooms, none broken. Highest: direct 0.99963, Electricity 0.9917, Blast 1.000000 (not over), an early Blast burst
  1.000000, Gas 0.52.
- 2026-12-24, before the merge: 15,784 rooms with a bound (620 with spread kills) and 20,739 before the repair, none over;
  the Blast step broken 78 times in about 660,000 asks before its repair, never after.

#### Pruning, counted again after the repairs (measured)

2026-12-27, laptop, one thread at low priority beside other work, CPU seconds (user + system) of `runShard`, one run each, so
rough. Mission walks against a level 150 Corrupted Heavy Gunner, default room, 20 builds kept. "Pinned": three mods fixed
(2,002 combinations, 3,842 builds priced) so that the walk without pruning fits the machine's limits; the kept builds of the
two walks are the same file, byte for byte, in all three.

| Weapon | Tree | Given up | CPU with the bound | CPU without pruning | Ratio |
|---|---|---|---|---|---|
| Soma Prime | pinned (Serration, Split Chamber, Vital Sense) | 3,431 of 3,842 (89%) | 6.5 s | 43.9 s | 6.8x |
| Hek | pinned (Primed Point Blank, Hell's Chamber, Primed Ravage) | 2,852 of 3,842 (74%) | 58.5 s | 259.9 s | 4.4x |
| Baza Prime | pinned (Serration, Split Chamber, Vital Sense) | 3,502 of 3,842 (91%) | 13.2 s | 91.4 s | 6.9x |
| Nikana Prime | five mods pinned, 220 combinations | 0 of 284 | 1.6 s | the same walk | 1x: no bound for swings |
| Soma Prime | whole tree, 24,310 combinations | 43,051 of 44,157 (97.5%) | 22.0 s | not run here (360.0 s on the PC on 2026-12-24) | |
| Soma Prime | whole tree, 5 kept | 43,404 of 44,157 (98.3%) | 22.0 s | | |

Before the repairs the whole Soma Prime tree (100 kept, on the PC) took 30.1 s with 41,971 given up: the Blast and Gas repairs
cost this weapon nothing. Hek pays most for its range falloff: every build that is not given up prices seven runs of fights.
Not measured: the whole trees of Hek and Baza Prime (over the job limit of this machine), an all-rounder set, a search with
the default 800 kept (a lower floor, so less is given up), A B B A rounds.

#### What stays assumed

The two facts about today's data that the tests of A2 pin, falloff at most 1 (A5, pinned in tests/room-bound-stacks.test.ts), and
rounding (A7). A2's one assumed case (appendix A, S4: a status chance of 0 without stacks and above 0 with them) gets no bound any more
(`onlyAdds`).

#### Independent review (2026-12-27)

A second session attacked the bound with a random search of its own: 27,810 rooms with a bound, 7,229 of them with spread kills, none over it;
37 small mission searches with and without pruning, same builds. Highest score over bound: 0.999999 in rooms that stand idle, 0.94 with
spread kills. It refuted A3 as first written (above) and asked for the two conditions in `onlyAdds`.

#### With a score to beat (#492)

`mostRoomScore(ceiling, floor)` tries one `N` in step 7, `min(512, max(32, 1.5 x floor))`, and says nothing when the sum reaches it.
Step 7 holds for any `N`, and saying nothing is always allowed, so this can only cost pruning. Before it, `N` was doubled until
the sum stayed below it, which took up to 4.8 times the CPU of the unpruned search in rooms where no build could be given up.

Not touched, because they change scores: the Blast ceiling between knots (fire rate over sustained rate) is loose for small
magazines, and the room's own extension of Blast past a kill (`blastBy`) and the early burn death (`diesAt`) look like model
flaws (section 5, "Model oddities").

---

## Appendix E. Report on published work

Written 2026-12-23. Since then candidates 1 and 3 were merged as #428 and candidate 2 as #432. Its sources R1 to R15 are S16 to S30 in section 8, in a different order.

### Published work that could speed up the brute force: what fits and what does not

Written 2026-12-23. Code read: main at commit e815233 (read only).
Experiments ran on a copy of its `src` and `data` in `exp/copy`, with counters and switches added to
the copy. No repository was changed.

Rule kept throughout: results stay the same or get better. Every variant below was checked to keep
the same 800 builds with the same scores as the walk that ships (`"same": true` in every output file).

#### How things were measured

No speed benchmark was run (they are due tomorrow with `perf`). Everything here is a **count**.

- **Priced hits**: calls of `hitOnce` in `src/engine/damage.ts` that price a hit (not the ones that
  only route to the steady estimate). One build refused before its first fight costs 1. A run of 10
  kills priced in full costs 130 to 500. A run given up part-way costs 80 to 375.
- Hits are not equal in cost, so a ratio of hits is not a ratio of CPU time. The one place both were
  recorded (CPU time of the whole walk, as a side effect, on a busy PC): Soma Prime, 4.1x fewer hits
  and 3.0x to 4.0x less CPU time; Hek, 3.7x fewer hits and 3.7x less CPU time. Treat the hit ratios
  as the upper end until `perf` says otherwise.
- All trees: steady estimate, 10 kills, Steel Path, keep 800 (what a search with `limit: 5` keeps),
  one thread, one shard. `pool` 13 to 20 gives 3,003 to 125,970 mod sets.

Scripts and raw output: `exp/` (list at the end). PDFs that were read: `pdf/`.

#### Where the walk's work goes today

`exp/variants.ts`, the row `normal`. Orders = mod sets x slot orders.

| Tree | Orders | Refused before a fight (hits) | Given up during the run (hits) | Priced in full (hits) |
|---|---|---|---|---|
| Hek ttk, 3,003 sets | 8,485 | 4,304 (4,304) | 460 (80,666) | 3,721 (894,241) |
| Soma Prime ttk, 24,310 sets | 44,157 | 38,792 (38,792) | 1,058 (197,293) | 4,307 (1,157,216) |
| Lanka kpm, 43,758 sets | 63,914 | 56,948 (56,948) | 3,722 (1,394,109) | 3,244 (1,613,224) |
| Nikana Prime ttk, 43,758 sets | 86,760 | 74,115 (74,115) | 7,019 (1,261,193) | 5,626 (2,120,613) |
| Ignis Wraith kpm, 43,758 sets | 102,888 | 94,310 (94,310) | 3,329 (1,097,699) | 5,249 (2,495,918) |
| Hek dps, 43,758 sets | 86,704 | 72,526 (72,526) | 10,084 (1,058,304) | 4,094 (585,891) |
| Tigris Prime ttk (Corpus Tech 100), 43,758 sets | 76,069 | 63,882 (63,882) | 7,739 (615,110) | 4,448 (488,979) |
| Soma Prime ttk, 125,970 sets | 176,424 | 163,650 (163,650) | 9,079 (1,158,262) | 3,695 (821,814) |
| Hek ttk, 125,970 sets | 252,328 | 226,177 (226,177) | 21,710 (2,028,688) | 4,441 (595,523) |

Two things stand out, and the candidates below are aimed at them.

1. **3,200 to 5,600 runs are priced in full, but only about 1,000 to 1,500 have to be.** The rest were
   priced while the floor was still low and were pushed out of the kept list later. With the final
   floor known from the start (row `oracle`), 870 to 1,723 are priced in full. This cost is about the
   same for every tree size, so it is most of the work in small trees and a small part in big ones.
2. **Runs given up part-way are 2 to 12% of the orders and up to 71% of the hits** (Hek, 125,970 sets).
   They pass the bound on one build (#407) and then fight for 80 to 375 hits before the time runs
   out. Their share grows with the tree. `docs/group-bound.md` section 12 saw the same thing from
   the other side ("The time is in the sets it does not refuse").

#### Ranked candidates

| # | Candidate | Exact? | Measured saving (priced hits) | Effort |
|---|---|---|---|---|
| 1 | Check after every kill whether the kills left still fit in the seconds left | yes, same proof as #407 | 1.19x to 1.39x on trees of 43,758 sets and more; 1.03x to 1.06x on small ones | small |
| 2 | Price the leaves in order of their proven fewest seconds, stop at the first one past the floor | yes | 3.7x and 4.1x on the two small trees; 1.44x to 4.8x at 43,758 sets; 1.26x and 1.94x at 125,970; 3.9x for a walk that keeps 12,800 | medium |
| 1+2+3 | Both, plus: a slot order has to beat the best order of its own build | yes | 1.86x to 8.1x (table below) | |
| 4 | A run bound that knows statuses start at zero on every target | not proven; idealised version measured | would refuse 17 to 64% of the runs that are given up part-way | large (a proof) |
| 5 | Less garbage on the hot path | yes | not measurable by counting: 18.6 KB allocated per priced hit | large |
| 6 | Simulator: steps that end on events instead of 20,000 fixed steps a run | changes numbers slightly | 17,000 to 25,000 steps a run whatever the weapon; Hek fires 51 pulls in them | large, for the re-rank agent |

All variants, priced hits (factor against `normal`):

| Tree | normal | 1: after each kill | 2: best first | 1+2+3 | oracle floor |
|---|---|---|---|---|---|
| Hek ttk, 3,003 sets | 981,048 | 949,649 (1.03x) | 268,050 (3.66x) | 211,752 (4.63x) | 265,712 (3.69x) |
| Soma Prime ttk, 24,310 sets | 1,397,004 | 1,320,281 (1.06x) | 341,933 (4.09x) | 283,891 (4.92x) | 338,065 (4.13x) |
| Lanka kpm, 43,758 sets | 3,069,999 | 2,397,198 (1.28x) | 1,349,804 (2.27x) | 767,662 (4.00x) | 1,306,030 (2.35x) |
| Nikana Prime ttk, 43,758 sets | 3,466,820 | 2,922,875 (1.19x) | 1,235,797 (2.81x) | 852,138 (4.07x) | 1,206,891 (2.87x) |
| Ignis Wraith kpm, 43,758 sets | 3,695,017 | 3,096,815 (1.19x) | 766,489 (4.82x) | 453,759 (8.14x) | 762,110 (4.85x) |
| Hek dps, 43,758 sets | 1,811,827 | 1,354,848 (1.34x) | 1,147,667 (1.58x) | 743,719 (2.44x) | 1,207,925 (1.50x) |
| Tigris Prime ttk, 43,758 sets | 1,178,344 | 860,669 (1.37x) | 816,729 (1.44x) | 506,441 (2.33x) | 805,732 (1.46x) |
| Soma Prime ttk, 125,970 sets | 2,155,356 | 1,583,971 (1.36x) | 1,108,383 (1.94x) | 750,900 (2.87x) | 1,096,974 (1.96x) |
| Hek ttk, 125,970 sets | 2,874,909 | 2,066,551 (1.39x) | 2,280,984 (1.26x) | 1,543,184 (1.86x) | 2,249,427 (1.28x) |

"oracle floor" is the walk that ships with the final floor given from the start. No search order and
no warm start can beat it with the bounds the code has now. Candidate 2 reaches it within 1 to 5%.

##### 1. After every kill: can the kills left still fit? (small change, recommended first)

**What.** `fightRun` (`damage.ts`) gives a run up when the kills so far have taken longer than
`allowed`. `hopelessRun` proves before the first fight that `kills` kills need more pulls than the
trigger fires in `allowed` seconds. The same claim holds for the rest of a run: after kill j, the
`kills - j` kills left need at least `fewestPulls(ceiling, kills - j, allowed - seconds)` pulls, and
the trigger fires at most `pullsBy(full magazine, allowed - seconds)` in the seconds left. If the first
is larger, the run is too slow. No new hit is priced: the ceiling is the one `hopelessRun` already
computed.

**Source.** Rakthanmanon et al. 2012 (UCR suite), section 4.1.4, "Early abandoning of DTW": the exact
cost so far plus a lower bound for the part not yet computed is a lower bound for the whole, so the
computation stops as soon as that sum passes the best so far. Read: section 4 and 5.3.1.

**Assumptions, and whether the code meets them.**
- A valid lower bound for any suffix of the run. `docs/formulas.md` section 14, points 1 to 5, prove
  it for a whole run. For a suffix three things have to hold, and they do:
  the ceiling takes on-kill stacks at their cap (`atFullStacks`), so it covers a run that starts with
  some; a window of L seconds holds at most the pulls of a window that starts with a full magazine
  (`dot.ts` `pullsBy`: fire, then spool-up and reload; this is the statement of group-bound.md 4.5);
  and the ceiling was built for fights of up to `allowed` seconds, and the fights left are shorter.
- The step tolerance `creditedPulls` is taken with the full `allowed`, which only adds credit.
- It applies wherever `hopelessRun` applies and nowhere else (not: one kill, attenuation, crit below
  1x, builds priced twice).

**Saving.** Measured: 1.19x to 1.39x fewer hits on the seven trees of 43,758 sets and more, 1.03x to
1.06x on the two small ones. Of the runs given up part-way, 93 to 99% are now stopped by this check,
6 to 49% of them right after the first kill. It also acts in the planning's quick searches and in the
riven picker, which were not counted here (performance.md: "86% of a search's time goes to runs that
are given up").
A second form gives each fight only the seconds the later kills leave (`E3b` in the scripts). It adds
2 to 4% and needs a bisection per kill. Probably not worth it.

**Cheapest experiment that would prove it wrong.** `tests/run-bound.test.ts` style: random runs,
take the true time S of the run, set `allowed = S x (1 + 1e-9)`, and assert the check never fires.
In the nine trees here the kept builds and scores did not change, which is a weaker form of that test
(a wrong cut only shows when it hits a kept build).

##### 2. Best first: price the leaves in order of their bound (recommended for small and medium trees)

**What.** Pass 1: give every (set, slot order) its proven fewest run seconds (`fewestRunSeconds`,
one priced hit: the same hit the walk spends on it today). Sort. Pass 2: price in that order with
the floor of the kept list; stop at the first entry whose bound is past what the floor allows. Every
later entry has a larger bound, so it is too slow as well.

**Source.** Seidl and Kriegel 1998, "Optimal multi-step k-nearest neighbor search". Their setting:
an expensive exact distance and a cheap lower bound of it. Lemma 2: an algorithm is correct and
prices the fewest candidates possible if and only if it prices exactly those whose lower bound is at
most the k-th best exact value. Their algorithm (figure 7) gets there by taking candidates in order
of the lower bound and stopping when the bound passes the current k-th best. Read: sections 1, 4.1,
4.2 and the result paragraphs of section 5; not the proof in 4.3 and 4.4 line by line.
Mallia et al. 2020 measure the same effect for text search: a top-1000 query with the final threshold
known from the start ran 1.27x to 1.42x faster than one starting from zero (their table 4), and a
wrong high guess forces a rerun. Read: all but parts of section 3.

**Assumptions, and whether the code meets them.**
- The cheap value is a true lower bound of the exact one: `fewestRunSeconds` against the run's
  seconds; score <= kills / seconds (`pruning.ts` `secondsAllowed`). Met for ttk, kpm and dps with
  `pricedOnce` builds. Where nothing is proven the bound is 0 and the entry is priced first.
- All candidates can be listed. Met: `runShard` walks every leaf anyway. Memory: one number and one
  index per order, about 16 MB per million orders.
- The count matches the lemma: pass 2 priced exactly as many entries as the oracle walk fights
  (Soma Prime 24,310 sets: 1,909 both; Soma Prime 125,970: 8,484 against 8,451 + 33).

**Saving.** The table above. It removes the 2,000 to 4,000 full runs that the walk prices too early,
which is a fixed amount of work per walk. So: 3.7x and 4.1x on the two small trees, 1.44x to 4.8x at
43,758 sets, 1.26x at 125,970 sets of Hek, and less than that on a tree of two million. With keep 12,800
(the widened second walk of `simulateUntilSafe`) the fixed amount is larger; see the numbers at the
end. Where it pays most: the riven search (16 or more brute forces over small trees), small pools,
and the second walk.

**What it costs.** Two passes instead of one, so progress reporting and the abort signal need a
second phase. Shards: each worker sorts its own share and reads the shared floor; nothing else
changes. It does not combine with the group ceiling (`group-bound.ts`): that one skips subtrees
without listing their leaves, this one lists every leaf. group-bound.md section 12 measured at most a
few percent for the group ceiling, so on today's numbers this is the better use of the same idea.

**Cheapest experiment that would prove it wrong.** Already run: `exp/variants.ts` compares the kept
scores of nine trees. What is not covered: all-rounder sets, group and mission objectives (they have
no run bound, every entry would have bound 0 and nothing is gained), and several shards.

##### 3. A slot order has to beat the best order of its own build (tiny change)

**What.** `leafScorer`'s `scoreSet` prices each slot order against the walk's floor. Only the best
order of a set is kept, so a later order has to beat the best one so far. #414 does this in the
simulated re-rank (`bestOrder`); the walk does not.

**Source.** Adaptive capping (S3, S4 in the research file), already used for #414.

**Saving.** 1.03x to 1.09x alone (three trees). It only acts on sets near the floor.

**Wrong if.** A tie between two orders is broken differently than today. The scripts compare scores,
not which of two equal orders is named. `scoreSet` keeps the first of equals; raising the floor to
the best score does not change that, because a run equal to the floor is not given up.

##### 4. A run bound that knows every target starts with no statuses (idea with numbers, no proof)

**What.** The bound on one build prices one hit with every status at its cap and lets every pull of
the run deal that. But each target starts with none, and a weapon that kills in three pulls never
sees ten Viral stacks. On the kept builds the bound is far from the truth:

| Tree | Bound / true seconds, median (10% to 90%) | Idealised ramp bound | Runs let through by today's bound | Of those the ramp bound refuses |
|---|---|---|---|---|
| Hek ttk, 125,970 sets | 0.19 (0.13 to 0.30) | 0.51 (0.39 to 0.67) | 22,156 | 14,087 (64%) |
| Soma Prime ttk, 125,970 sets | 0.28 (0.17 to 0.41) | 0.57 (0.41 to 0.74) | 8,484 | 4,119 (49%) |
| Nikana Prime ttk, 43,758 sets | 0.36 (0.22 to 0.49) | 0.42 (0.24 to 0.63) | 7,231 | 1,225 (17%) |
| Lanka kpm, 43,758 sets | 0.57 (0.40 to 0.68) | 0.67 (0.47 to 0.78) | 4,290 | 890 (21%) |

The idealised bound (`rampRunSeconds` in `exp/copy/src/engine/damage.ts`): the n-th pull of a fight
meets at most the stacks that n pulls can cause; the mean worth of the first N pulls is replaced by
its least concave majorant, which keeps "pulls needed" convex in the fight's length, so the Jensen
step of section 14 still goes through. On 6,550 builds priced in full it was never above the true
time (largest 0.97).

**Why it is not a proof.** The steady estimate prices all pulls of a time step at one state
(group-bound.md 4.4, 4.5). A step can hold several pulls, so a pull can meet stacks of pulls fired
after it in the same step. A proof has to charge each pull with the stacks at the end of its step,
and steps grow to an eighth of the fight's length. Ticks and Heat stay at the full ceiling in the
prototype. It costs 19 hits a build as written (a grid of pull counts); a real one would stop at the
caps and need fewer.

**Source.** UCR suite section 4.2.4, "Cascading lower bounds": bounds of rising cost and tightness
in a row, each only for what the cheaper one let through; "removing any lower bound makes search at
least twice as slow". That is the place of this bound: after the one-hit bound, before the first fight.

**Saving at most.** It can only remove runs that are given up part-way: 17 to 64% of them. With
candidates 1 to 3 in place those runs are 53% (Soma Prime) and 67% (Hek) of the hits on the two big
trees. Taking the refused share off them gives 1.76x on Hek and 1.35x on Soma Prime before the bound's
own cost. At 19 hits a build, as prototyped, that shrinks to 1.19x and 1.04x; at 6 hits it would be
about 1.5x and 1.2x. So it only pays with a cheap grid. These are sums over counts, not a run.

**A smaller relative, measured (`E5`).** A Slash or Toxin proc ticks for at most the mean length of
a fight (`min(ticks, T)` is concave, so Jensen holds). Zero extra hits. 1.24x more on Nikana Prime
(852,138 to 686,554 hits on top of 1+2+3), 1.00x to 1.06x on the other five trees tried.

**Who.** This is the group-bound agent's and the proof agent's ground. The numbers say where the
slack is: not in the group part (free slots), but already in the bound on one finished build.

##### 5. Less garbage on the hot path

**What was counted.** V8's sampling heap profiler with collected objects included (`exp/alloc-sites.ts`),
one walk of Soma Prime, 24,310 sets: **26.0 GB allocated, 18.6 KB per priced hit, 588 KB per order.**
No site stands out: `hitOnce` 6.4%, `shotDamage` 6.3%, `computeDot` 5.9%, the proc-rate closure
in `dot.ts` 5.9%, `profileOf` (`hit.ts`) 5.6%, `withSteadyCrit` 4.6%, `hitDot` 4.3%,
`addImpactProcs` 4.1%, `pulledWithin` 3.7%, `hitContext` 3.5%, then 25 more above 0.3%.
(Line numbers in the output are those of the copy.)

**Sources.** V8 blog, "The story of a V8 performance cliff in React" (read in full): a number
outside the small-integer range in an object field lives in its own heap object, and with pointer
compression V8 can no longer store doubles inside the object. V8 blog, "Turbocharging V8 with mutable
heap numbers" (read in full): removing one such allocation per call made a benchmark 2.5x faster.
So a copy of a `ResolvedBuild` (`{ ...build, critChance, ... }` in `withSteadyCrit`, `withStatusCaps`,
`{ ...build, startPhase: 0 }` in `runTooLong` and `withStatusCaps`) allocates the object and one
heap number per fractional field.

**Does the code meet the assumptions?** Yes for the mechanism. The size of the gain is unknown: the
only evidence that garbage costs time here is #374 and #376 in performance.md (8 threads: 1.5x from a
2 MB nursery; 16% less garbage gave 8% on CI).

**Saving at most.** Not known from counts. Tomorrow's `perf` run should report the share of cycles in
the scavenger and in allocation (V8's `Scavenger::`, `Heap::AllocateRaw`, `memset`-like fills) for 1
and for 8 threads. If that share is under 10%, drop this.

**Cheapest experiment.** Change `runTooLong` to pass a fixed small object instead of
`{ ...build, startPhase: 0 }` (it is called up to 25 times per `fewestRunSeconds`), count bytes with
`alloc-sites.ts` before and after, then time it in CPU time, old and new in turns.

WebAssembly SIMD and typed-array layouts were not followed up: the hot path is branchy object code
with no flat numeric loop to vectorise, and no measurement points there.

##### 6. The fight simulation: fixed steps (for the re-rank agent)

**What was counted** (`exp/sim-steps.ts`, the 20 best kept builds, runs of 10 kills):

| Weapon | Step | Steps a run | Pulls a run | Steps per pull |
|---|---|---|---|---|
| Soma Prime | 4.0 ms | 17,337 | 1,281 | 13.5 |
| Hek | 1.26 ms | 25,406 | 51 | 503 |

`simulationTiming` sets the step to estimate / 20,000 (1 to 10 ms), so every run costs about 20,000
steps whatever happens in it. `firing()` shows the model is a flow (a fraction of a pull each step),
not single shots: between a magazine running dry, a reload ending, a tick line, a status reaching its
cap and a window starting to expire, every rate changes smoothly.

**Source.** Buss and Al Rowaei 2010 (read: abstract, sections 1 and 2, results summary,
conclusions): a fixed time step is Euler's method; its error depends on the step, and a large step
"obtains the incorrect answer very rapidly"; advancing from event to event has no such error.

**Fit.** The coarse-step test in performance.md (up to 4% off at 4x steps when a kill falls near a
reload) is what this paper predicts for steps that do not end on the events. Steps that end exactly
on the reload start and end and on the tick lines were not tried. They would not give bit-identical
numbers, so by the project rule the user has to decide; that is why this is a lead and not a
recommendation.

#### What was rejected, and why

| Idea | Source (how much read) | Why not |
|---|---|---|
| Warm start / priming the floor from a guess or a sample | Mallia et al. 2020 (most) | A guess that is too high forces a rerun; a safe one has to come from 800 real builds. Candidate 2 gets within 1 to 5% of the perfect floor with no guess |
| Threshold algorithm, NRA (sorted access per attribute) | Fagin, Lotem, Naor 2001 (abstract, section 1 definitions) | Needs a score that is monotone in each attribute. No stat is (formulas.md section 14) |
| A* optimality, general best-first | Dechter and Pearl 1985 (abstract, statement of theorem 8) | Nothing beyond Seidl and Kriegel for leaves. For subtrees it needs the group ceiling, which is loose (group-bound.md 11.1: about half) |
| Successive halving, Hyperband-style racing | Jamieson and Talwalkar 2015 (sections 1 to 3) | Guarantee only if the budget is larger than a quantity that depends on how fast each candidate's value settles, which is unknown. Not exact. The exact relative (stop a run once too slow) is already in `pruning.ts` |
| Ranking and selection, common random numbers | Hong, Fan, Luo 2021 (abstract only) | They handle noise. The simulation has none: same build, same number (performance.md #224). Nothing to average |
| Statistical culling of gear sets | SimulationCraft ProfileSet wiki (full page), pull request 10597 (full thread) | Same reason: t-tests on noisy simulations, probable guarantee only. Their own review notes the multiple-comparison problem |
| Affine arithmetic for the group ceiling | de Figueiredo and Stolfi, SCAN 2002 slides (first half; the paper was not read) | It removes slack from quantities maximised independently. Measured here: the slack is already in the bound on one finished build (0.19 to 0.57 of the truth), where nothing is maximised independently |
| Dominance, grouping equal items | DIM loadout optimizer, HSR optimizer (third-party summaries of the code only) | Both sum monotone stats. Measured before in performance.md: 0 to 2 mods a weapon |
| Meet in the middle, decision diagrams, bounds from pairs of mods | no source opened | The score does not split into two halves that can be sorted apart; merging states of a diagram by the largest pool is what the group ceiling does. Not looked into further, so no claim beyond that |
| Next-event simulation with a queue of shots | Buss and Al Rowaei 2010 | The simulator is a flow model, not single shots (candidate 6 is the form that fits) |
| Incremental re-evaluation when one mod changes | none needed | `resolveBuild` is 0.035 ms of about 1 ms (performance.md #407); the fight depends on the whole build |
| Work stealing for the walk | none needed | Every worker takes every `shards`-th leaf (`runShard`), which is balanced by construction |
| Tick-capped run bound (E5) | own, with Jensen as in section 14 | Kept as a note under candidate 4: 1.24x on Nikana Prime, 1.00x to 1.06x elsewhere |

#### For the other two agents

**Group bound to rivens (a).**
- The slack that matters is in the bound on one build, not in the free slots (candidate 4's table).
  A riven only changes the pools; a tighter bound on one build helps every riven run.
- Candidate 1 is in `fightRun` and needs no riven work: it acts on any base, also one with a riven,
  wherever `hopelessRun` acts today.
- Riven runs are small trees with a bar (`keepAbove`). Small trees are where candidate 2 is worth
  most (3.7x and 4.1x in hits on the two small trees here). A riven run itself was not counted.

**Re-rank and room (b).**
- Candidate 6: about 20,000 steps a run for every weapon; steps that end on events are untested.
- The widened walk (`simulateUntilSafe`, keep 12,800) repeats the whole walk. With candidate 2 the
  sorted list can go on from where it stopped: the entries priced in full keep their scores, only
  those given up have to be priced again against the lower floor.
- Candidate 3's twin is already in the re-rank (#414).
- Successive halving and statistical culling give probable results only; nothing exact was found for
  the simulated re-rank beyond what is there.

#### Keep 12,800 (the widened walk)

Soma Prime ttk, 125,970 sets, keep 12,800 instead of 800 (`exp/out/log-batch-e.txt`). The kept scores
are the same in all four.

| Variant | Priced hits | Runs priced in full |
|---|---|---|
| normal | 27,765,276 | 47,168 |
| 2: best first | 7,108,081 (3.91x) | 18,314 |
| 1+2+3 | 4,234,973 (6.56x) | 15,941 |
| oracle floor | 6,774,519 (4.10x) | 15,474 |

The widened walk costs 13 times the first one (2,155,356 hits at keep 800), and most of that is runs
priced before the floor is up. How often a search widens was not counted; the re-rank agent will know.

#### Limits of this report

- Counts, not times. The ranking can change after `perf`.
- One enemy per tree, mostly Corrupted Bombard 150; one Corpus target (shields). No all-rounder set,
  no group or mission objective, no riven in the base, no Incarnon form, no arcanes.
- One thread and one shard. Shared floors between threads were not exercised.
- Candidate 1's validity rests on my reading of section 14 and group-bound.md 4.5 and 6.6. It should
  get the same random attack as #407 before it ships.
- Sources were found with the sharp-search tool. It cannot fetch PDFs, so the PDFs were downloaded
  with curl (a fallback) and read as text.

#### Scripts and output (`exp`)

| File | What |
|---|---|
| `copy/` | `src`, `data` of commit e815233 with counters (`globalThis.__C`) and switches (`globalThis.__G`); search for `__C`, `__G`, `Experiment`, `Counting experiment` to see every change |
| `walk-counts.ts` | normal walk against the oracle floor; writes the plan and the kept builds |
| `variants.ts` | every variant on one plan; checks the kept scores are the same |
| `run-batch.sh` | several requests in a row |
| `tightness.ts` | bound / true seconds; how many runs a tighter bound would refuse |
| `ramp-bound.ts` | the idealised ramp bound of candidate 4 |
| `alloc-sites.ts` | bytes allocated by function |
| `sim-steps.ts` | simulation steps per pull |
| `summarize.py` | all `out/variants-*.json` as one table |
| `out/` | every result as JSON, the logs, the plans |

Run any of them from `exp/` as `free-cpus mem-cap 2G node <script> ...`; the usage line is at the top
of each file.

#### Sources

| Key | Source | Read |
|---|---|---|
| R1 | T. Seidl, H.-P. Kriegel, "Optimal Multi-Step k-Nearest Neighbor Search", SIGMOD 1998. <https://doi.org/10.1145/276304.276319>, [PDF](http://www-db.deis.unibo.it/courses/SI-LS/papers/SK98.pdf) | sections 1, 4.1, 4.2, results of 5 |
| R2 | T. Rakthanmanon et al., "Searching and Mining Trillions of Time Series Subsequences under Dynamic Time Warping", KDD 2012. <https://doi.org/10.1145/2339530.2339576>, [PDF](https://www.cs.ucr.edu/~eamonn/SIGKDD_trillion.pdf) | section 4, 5.3.1 |
| R3 | A. Mallia, M. Siedlaczek, M. Sun, T. Suel, "A Comparison of Top-k Threshold Estimation Techniques for Disjunctive Query Processing", CIKM 2020. <https://doi.org/10.1145/3340531.3412080>, [PDF](https://research.engineering.nyu.edu/~suel/papers/thresh-cikm20.pdf) | all but parts of section 3 |
| R4 | R. Dechter, J. Pearl, "Generalized Best-First Search Strategies and the Optimality of A*", JACM 32 (1985). [PDF](https://ics.uci.edu/~dechter/publications/r0.pdf) | abstract, statement of theorem 8 |
| R5 | R. Fagin, A. Lotem, M. Naor, "Optimal Aggregation Algorithms for Middleware", PODS 2001. <https://arxiv.org/abs/cs/0204046> | abstract, section 1 |
| R6 | K. Jamieson, A. Talwalkar, "Non-stochastic Best Arm Identification and Hyperparameter Optimization", AISTATS 2016. <https://arxiv.org/abs/1502.07943> | sections 1 to 3 |
| R7 | L. J. Hong, W. Fan, J. Luo, "Review on Ranking and Selection: A New Perspective" (2021). <https://arxiv.org/abs/2008.00249> | abstract |
| R8 | A. Buss, A. Al Rowaei, "A Comparison of the Accuracy of Discrete Event and Discrete Time", Winter Simulation Conference 2010. [PDF](https://www.informs-sim.org/wsc10papers/135.pdf) | abstract, sections 1, 2, conclusions |
| R9 | L. H. de Figueiredo, J. Stolfi, "Affine Arithmetic: Concepts and Applications", SCAN 2002 slides. [PDF](https://lhf.impa.br/ftp/oral/aa.pdf) | first half of the slides; not the 2004 paper |
| R10 | V8 blog, "The story of a V8 performance cliff in React" (2019). <https://v8.dev/blog/react-cliff> | full page |
| R11 | V8 blog, "Turbocharging V8 with mutable heap numbers" (2025). <https://v8.dev/blog/mutable-heap-number> | full page |
| R12 | SimulationCraft wiki, "ProfileSet". <https://github.com/simulationcraft/simc/wiki/ProfileSet> | full page |
| R13 | SimulationCraft pull request 10597, profileset culling. <https://github.com/simulationcraft/simc/pull/10597> | full thread |
| R14 | DeepWiki summary of fribbels/hsr-optimizer, "Optimization Engine". <https://deepwiki.com/fribbels/hsr-optimizer/4-optimization-engine> | summary page, not the code |
| R15 | DeepWiki summary of DestinyItemManager/DIM, "Loadout Optimizer". <https://deepwiki.com/DestinyItemManager/DIM/3.2-loadout-optimizer> | summary page, not the code |

### All counts, by tree and variant

E2: slot order against its build's best. E3: check after every kill. E3b: the same with the seconds the later kills leave. E4: best first. E5: tick cap.

| Tree | orders | normal | E2 orderFloor | E3 incr | E3b | E5 dotCap | E2+E3b | E3b+E5 | E4 bestFirst | E4+E2+E3 | E4+E2+E3b | E4+E2+E3b+E5 | oracle | oracle+E2+E3b |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Hek-Corrupted_Bombard-150-dps-p18 k800 | 86,704 | 1,811,827 |  | 1,354,848 (1.34x) |  | 1,801,938 (1.01x) |  | 1,320,246 (1.37x) | 1,147,667 (1.58x) |  | 743,719 (2.44x) | 737,862 (2.46x) | 1,207,925 (1.50x) |  |
| Hek-Corrupted_Bombard-150-ttk-p13 k800 | 8,485 | 981,048 |  | 949,649 (1.03x) |  |  |  |  | 268,050 (3.66x) |  | 211,752 (4.63x) |  | 265,712 (3.69x) |  |
| Hek-Corrupted_Bombard-150-ttk-p20 k800 | 252,328 | 2,874,909 | 2,701,304 (1.06x) | 2,066,551 (1.39x) | 1,998,159 (1.44x) | 2,853,902 (1.01x) | 1,833,223 (1.57x) | 1,987,351 (1.45x) | 2,280,984 (1.26x) | 1,602,899 (1.79x) | 1,543,184 (1.86x) | 1,534,269 (1.87x) | 2,249,427 (1.28x) | 1,506,985 (1.91x) |
| Ignis_Wraith-Corrupted_Heavy_Gunner-150-kpm-p18 k800 | 102,888 | 3,695,017 |  | 3,096,815 (1.19x) |  |  |  |  | 766,489 (4.82x) |  | 453,759 (8.14x) |  | 762,110 (4.85x) |  |
| Lanka-Corrupted_Bombard-150-kpm-p18 k800 | 63,914 | 3,069,999 |  | 2,397,198 (1.28x) |  | 3,069,999 (1.00x) |  | 2,390,319 (1.28x) | 1,349,804 (2.27x) |  | 767,662 (4.00x) | 763,487 (4.02x) | 1,306,030 (2.35x) |  |
| Nikana_Prime-Corrupted_Bombard-150-ttk-p18 k800 | 86,760 | 3,466,820 |  | 2,922,875 (1.19x) |  | 3,272,180 (1.06x) |  | 2,751,076 (1.26x) | 1,235,797 (2.81x) |  | 852,138 (4.07x) | 686,554 (5.05x) | 1,206,891 (2.87x) |  |
| Soma_Prime-Corrupted_Bombard-150-ttk-p13 k800 | 44,157 | 1,397,004 | 1,286,261 (1.09x) | 1,320,281 (1.06x) |  |  |  |  | 341,933 (4.09x) | 283,891 (4.92x) |  |  | 338,065 (4.13x) |  |
| Soma_Prime-Corrupted_Bombard-150-ttk-p20 k12800 | 176,424 | 27,765,276 |  |  |  |  |  |  | 7,108,081 (3.91x) |  | 4,234,973 (6.56x) |  | 6,774,519 (4.10x) |  |
| Soma_Prime-Corrupted_Bombard-150-ttk-p20 k800 | 176,424 | 2,155,356 | 2,093,585 (1.03x) | 1,583,971 (1.36x) | 1,547,100 (1.39x) | 2,095,117 (1.03x) | 1,504,649 (1.43x) | 1,501,060 (1.44x) | 1,108,383 (1.94x) | 775,253 (2.78x) | 750,900 (2.87x) | 707,541 (3.05x) | 1,096,974 (1.96x) | 736,989 (2.92x) |
| Tigris_Prime-Corpus_Tech-100-ttk-p18 k800 | 76,069 | 1,178,344 |  | 860,669 (1.37x) |  | 1,153,513 (1.02x) |  | 825,932 (1.43x) | 816,729 (1.44x) |  | 506,441 (2.33x) | 494,225 (2.38x) | 805,732 (1.46x) |  |

| Tree | fate of the orders, normal walk: refused before a fight / given up in the run / priced in full (hits) |
|---|---|
| Hek-Corrupted_Bombard-150-dps-p18 k800 | 72,526 (72,526) / 10,084 (1,058,304) / 4,094 (585,891) |
| Hek-Corrupted_Bombard-150-ttk-p13 k800 | 4,304 (4,304) / 460 (80,666) / 3,721 (894,241) |
| Hek-Corrupted_Bombard-150-ttk-p20 k800 | 226,177 (226,177) / 21,710 (2,028,688) / 4,441 (595,523) |
| Ignis_Wraith-Corrupted_Heavy_Gunner-150-kpm-p18 k800 | 94,310 (94,310) / 3,329 (1,097,699) / 5,249 (2,495,918) |
| Lanka-Corrupted_Bombard-150-kpm-p18 k800 | 56,948 (56,948) / 3,722 (1,394,109) / 3,244 (1,613,224) |
| Nikana_Prime-Corrupted_Bombard-150-ttk-p18 k800 | 74,115 (74,115) / 7,019 (1,261,193) / 5,626 (2,120,613) |
| Soma_Prime-Corrupted_Bombard-150-ttk-p13 k800 | 38,792 (38,792) / 1,058 (197,293) / 4,307 (1,157,216) |
| Soma_Prime-Corrupted_Bombard-150-ttk-p20 k12800 | 110,238 (110,238) / 19,018 (6,603,810) / 47,168 (21,009,384) |
| Soma_Prime-Corrupted_Bombard-150-ttk-p20 k800 | 163,650 (163,650) / 9,079 (1,158,262) / 3,695 (821,814) |
| Tigris_Prime-Corpus_Tech-100-ttk-p18 k800 | 63,882 (63,882) / 7,739 (615,110) / 4,448 (488,979) |

---

## Appendix F. Best first: counts

Written 2026-12-24, merged as #432.

### Best first in the real walk (branch perf/best-first)

Counts only (priced hits), no times. Old = the walk of PR #428 (`block: 0`, or the copy of perf/rest-of-run-bound).

#### Files

| Path | What |
|---|---|
| `scripts/sync-copy.sh` | copies the worktree's `src` to `copy/` (or a git ref to `copy-<name>/`) and adds the counters |
| `scripts/counts.ts`, `run-counts.sh` | one plan, several block sizes, one thread; checks the kept builds are the same |
| `scripts/batch-a.sh` | the nine trees of `../papers/report.md` |
| `scripts/batch-b.sh` | shards one after the other, keep 12,800, keep 5, a bar (keepAbove) |
| `scripts/search-counts.ts`, `run-search.sh` | a whole search on the old and the new copy (threads: `walkHits`; riven search in one thread: `hits`) |
| `scripts/blocks.ts` | what each block did (debug counters; only works on a copy that has them) |
| `scripts/mutants.py` | breaks the change in 14 places, each must fail `tests/best-first.test.ts` |
| `scripts/summarize.py` | all count logs as one table |
| `scripts/bench.sh`, `bench-walk.ts`, `bench-search.ts`, `bench-summary.py` | tomorrow's benchmark: old and new in turns, CPU time and `perf stat` |
| `out/plan-*.json` | cached plans (made by the current code) |
| `logs/` | every log; `logs/v1-per-set/` is the first version (sets sorted by their best order's minimum), kept for the comparison |

#### What the first version taught

Sorting sets by the smallest minimum of their slot orders and pricing a whole set at a time gave 1.5x on Soma Prime
24,310 where slot orders one by one give 4.2x: a set's other orders are priced while the floor is still low. So the
orders are sorted, not the sets.

#### Counts (priced hits; old = tree order, PR #428; new = blocks of 65,536 sets)

One thread, one shard, keep 800, steady estimate, 10 kills, Steel Path. Same kept builds in every row (`sameKept`).

| Tree | old | new | factor | block 16,384 |
|---|---|---|---|---|
| Hek ttk, 3,003 sets | 439,628 | 212,455 | 2.07x | same |
| Soma Prime ttk, 24,310 | 1,200,730 | 283,989 | 4.23x | 4.16x |
| Lanka kpm, 43,758 | 2,028,781 | 773,814 | 2.62x | 2.56x |
| Nikana Prime ttk, 43,758 | 2,754,953 | 870,559 | 3.17x | 2.71x |
| Ignis Wraith kpm, 43,758 | 2,880,863 | 458,566 | 6.28x | 4.49x |
| Hek dps, 43,758 | 1,184,900 | 859,704 | 1.38x | 1.31x |
| Tigris Prime ttk (Corpus Tech 100), 43,758 | 750,515 | 522,614 | 1.44x | 1.44x |
| Soma Prime ttk, 125,970 | 1,539,690 | 774,870 | 1.99x | 1.90x |
| Hek ttk, 125,970 (two blocks) | 1,907,218 | 1,601,107 | 1.19x | 1.15x; one block of 1,000,000: 1,600,863 |

Other settings:

| What | old | new | factor |
|---|---|---|---|
| Soma Prime 125,970, keep 12,800 (the widened walk) | 21,956,105 | 4,422,275 | 4.97x |
| Soma Prime 24,310, keep 5 | 68,480 | 52,972 | 1.29x |
| Soma Prime 24,310, bar at 0.9 of the 800th score | 337,070 | 284,321 | 1.19x |
| Soma Prime 24,310, bar at the 800th score itself (nothing left to gain) | 277,167 | 278,943 | 0.994x |
| Soma Prime 24,310, whole search on 4 threads, the walk's hits | 1,295,332 | 318,803 | 4.06x |
| Riven search Soma Prime pool 11, 8 runs: hits inside its 9 walks | 1,658,410 | 679,444 | 2.44x |
| the same search, every hit (438,277 outside the walks, unchanged) | 2,096,687 | 1,117,721 | 1.88x |
| Riven search Hek pool 12, 24 runs: hits inside its 25 walks | 1,015,446 | 796,375 | 1.28x |
| the same search, every hit (3,506,902 outside the walks, unchanged) | 4,522,348 | 4,303,277 | 1.05x |
| api.test.ts QUICK with simulate (Braton, Butcher 30), every hit | 43,665 | 34,350 | 1.27x |

The bound's hit priced twice (once for the order, once in the run's ceiling): the ceilings built beyond one per
order are 1,909 of 283,989 hits (Soma 24,310), 1,740 of 212,455 (Hek 3,003), 21,943 of 1,601,107 (Hek 125,970).
Under 1.5% everywhere, so nothing was built to save it.

`logs/shards8-*.log`: eight shards run one after the other on one floor. That floor stays 0 until the last shard
publishes, so the hit counts there are far above what threads give; only `sameKept` matters in those logs.
`shards8-hek-p20` was stopped by hand (exit 143) after its first row.

#### Checks

- `logs/mutants.log`: 14 of 14 broken copies fail `tests/best-first.test.ts`.
- `logs/tests-summary.log`: the affected test files, one exit code each.
- `logs/verify-*.log`: whole searches with `verifyPruning` (threads, riven search, dps with a required status, few Forma).
- Test files that start a thread per core (`bruteforce.test.ts`, `api.test.ts`) crawl under `mem-cap 3G` with 28 threads
  (2.3 GB used, MemoryHigh 2 GB, 259,536 throttle events). They were run as
  `free-cpus --no-follow mem-cap 3G taskset -c 20-27 node --test tests/<file>`: 0.9 GB, no throttling.

---

## Appendix G. Riven picker: working notes

Written 2026-12-24. The finished part is merged as #437. The claims are settled in appendix B, and question 4 is answered in appendix A: the gap was real and is repaired.

### Riven picker: handover, 2026-12-24

Branch `research/picker-bound` (origin/main with #326 merged in; not pushed).
Done there: idle stats, locked stats (Cannonade, Acuity), likely best first, the shortlist's floor. Docs: formulas.md, sections 9 and 14.
Tests: tests/riven-picker-work.test.ts. Results of the last checks: logs/tests.log, logs/mutate*.log, logs/whole/.

#### Open
1. Proofs, for the proof agent: claims-for-the-proof-agent.md (average fight, first fight, and a possible gap in the bound
   that is in main). Largest gain left: on the old order of work, claim 1+2 would save a further 25 to 65% of the picker's hits, before their own cost.
2. Benchmark with perf: `scripts/bench-picker.sh 2 "hek soma melee bow"`. Never run; only its syntax is checked.
3. Decisions for the user: stats that are only useless in the present build (logs/idle-sweep-*.log). Leaving them out
   changes results, since another mod can bring them to life.
4. Not measured: groups saved per rule on Incarnon forms and on weapons without a physical type (on the four test weapons only the weak
   point rule merges anything); all-rounder riven searches before/after; riven searches with several workers before/after
   (the tests do compare 1 and 3 workers in the picker).
5. Arch-melee (`archmelee`) falls back to the rifle riven table in `rivenClass`. Looks wrong; in main already; not looked into.
6. The Damage stat changed nothing in 2 random Okina Prime builds (melee, sweep 0). Not looked into.

#### Scripts
mk.sh (instrumented copy of a ref), search.ts (whole search), whole.sh, picker-count.ts (picker alone), mutate.py (breaks one
rule at a time in mut/), idle-sweep.ts, shadow-count.ts (claims 1 and 2), bench-picker.sh.
The folders counted*, proto-*, shadow, idle, locks, order, sets, main, main2, final, mut are source copies and can be deleted once
the proofs are settled (shadow and proto-* hold the prototypes).

### Open claims (input for a proof agent). Nothing here is in the worktree.

Terms: S = seconds allowed for the run of K kills (secondsAllowed), P = most pulls the run can fire in S
(creditedPulls(pullsBy(fresh, S))), ceiling = one hit at the statuses a fight can hold at most (withStatusCaps).
Prototype of claims 1 and 2: shadow/src/engine/damage.ts (search "By pulls"), counts scripts/shadow-count.ts, logs/shadow2-*.log.
Prototype of claim 3: proto-first/ and proto-probe/, logs/proto-*.log.

#### Claim 1: average fight by pulls (p1)
In a run of K kills within S seconds some fight fires at most P/K pulls. No fight that fires at most P/K pulls holds
more status stacks than `withStatusCaps(build, S, mostPulls = P/K)`. So when one hit at those stacks, times P/K pulls plus
its DoT, cannot kill, the run takes longer than S and may be given up before its first fight.
Missing: (a) pulls are credited at the mean stacks of their step, so the P/K needs a margin of half a step's pulls (added in
the prototype, not proven enough); (b) the Heat chain of an earlier fight's time: taken as long as S; (c) stacks of a
layer kept from one fight to the next must not exist (they do not in SteadyFight as read; to be shown).

#### Claim 2: average fight by time (t1, tN)
Some fight lasts at most T = S/K. In it the stacks are at most those reachable in T from a full magazine, and the DoT tick
seconds are at most pullsIntegral(fresh, T - first tick delay). tN: the same over N segments that END ON THE STEP GRID, each
priced at the state of its own end, pulls as late as possible.
Missing: (a) small magazines bunch pulls late: "as late as possible" is greedy in the prototype; show it dominates;
(b) segments off the step grid are WRONG (the first version did that and it is unsound: steps are priced at mean stacks);
(c) after a kill the same ceilings may be asked again with S'/K' <= S/K: follows if 1 and 2 are monotone in S/K.
Also needed for both: crit multiplier below 1 clamped to 1 in the ceiling (today "no answer").

#### Claim 3: no fight is faster than one from a full magazine at capped on-kill stacks
If T1 is that fight's length and K x T1 > S, the run may be given up. Conditions used: a ceiling exists, no Cold procs,
and no reload or reload + spool >= 0.5 s (one step). Needs its own hit cache (a shared one changed scores by up to 6e-6).
Sketch: same time grid for all fights; most pulls in every window from a full magazine; spendLayers is monotone when
the health rate >= the bypass rate; a step after a resumed reload sees at most what the full-magazine fight sees at that
step's start. Missing: the kill root across different steps, the end of the grid (48 steps), fights shorter than 2 steps.

#### Measured
Violations found: 0 for each claim, over all runs of the picker requests of the four cases. That is no proof and no random attack.
Hits of today's picker the claims would save (runs with a bar only; "plain" = refused by today's bound):
| request | hits | plain | p1 | t1 | t4 | p4+t4 |
|---|---|---|---|---|---|---|
| bow 1 | 1,427,129 | 112,955 | 404,048 | 801,593 | 1,038,474 | 1,039,854 |
| bow 2 | 3,098,972 | 94,345 | 593,263 | 999,127 | 1,442,987 | 1,451,345 |
Hek, Soma, melee: logs/shadow2-*.log. Every number is before the ceilings' own cost (1 hit each, N for tN) and on the old order of work.
Claim 3 alone: Hek -32% and -36%, Soma -38% and -42% of the hits; melee not measured (excluded by a wrong condition); bow none.

#### Question 4: a possible gap in the bound that is in main (#407)
fewestPulls takes max over the layers of the SUMMED DoT (`max(dot.shield * w, dot.health * w)`), but ticks of different
types of one pull can land on different layers, which would need a sum of maxima (the stepped version uses `parts`).
Not shown to fail. To attack: shields + armour, Electricity + Slash, small Overguard, 2 to 10 kills.

---

## Appendix H. Mission searches: working notes

Written 2026-12-24, before appendix A. **Every point of the open list below is closed since 2026-12-27; appendix D is the current state.** In short: 1 (A1) is appendix A; 2 has a test per mutation; 3 (A4) is the guard `dilutesGasCrits` and appendix A, L6; 4 (A2) is appendix A and PR #442, which the room gets through `pullCeiling`; 5 is the attack with hand-made rooms; 6 is unchanged on purpose; 7: the two slow tests pin five mods and run in 5 s and 24 s, the full suite is left to CI; 8 is counted again. The first part is the review, the second the older hand-over it corrects.

### REVIEW 2026-12-24 (second session, read this first)

Verdict: **not proven as handed over; one step was false.** Repaired in commit bdc4f1f (branch `research/room-bound`, local
only). After the repair no step and no room is broken, but the bound is **not fully proven**: see "Open". Still off by default.
Full proof with proven / measured / assumed per step: `docs/room-bound.md` in the worktree.

#### What was false
- **Blast, step 5.** With range falloff the room reads a kill's Blast between two fights (`KnotCurve.spreadAt`), and
  `SteadyFight.blastBy` extends the last step's proc rate past the lower fight's own kill, across its reload. The room read up
  to **13.3x** the old ceiling `P(T) x 10 x perPull` (Baza Prime pushed to 2 pulls a magazine, 5 s reload, target at 1.21x pools;
  78 broken asks in about 660,000 over four runs). This is a break of the step, found on the curves. **No whole room over the
  bound was found** (hunt-blast.ts, 2,840 rooms with a claim, highest 1.0000 without spread kills; the directed pushed run
  got only 140 claims, so that hunt is thin).
- **Blast, burn deaths.** `diesAt` (room.ts) returns the burn-out time even when it is before `start + minSeconds`, so with a Gas
  cloud a fight can last less than one pull's time and `blastBy` still bursts one whole pull's stacks (measured: exactly 1.0
  pull). The old sum charged such a fight almost no pulls.
- **Gas +1, by argument only.** The cloud's +1 per tick is worth up to `settled procs / procs at half the fight` (up to 2 with
  Tau) x `(ticks - 1) / ticks` of the ceiling's +1 part. Factor 2 covers it only when the seed is above about 5. Never seen
  broken (worst 0.52 of the old ceiling with seeds down to 1e-4 of normal).
- **Kill credit** was missing in the first sum of `mostInLayout` (up to 2.6e-4 relative; the headroom is 1e-4).

#### What changed (bdc4f1f)
- damage.ts `spreadCeilings`: Blast x (fire rate / sustained rate) when `knotScales(xMax).length > 1`; `perFight` of one pull's
  Blast when the build has Gas; Gas = ticks on the target + cloud's seeded part x max(1, stacks / 10) + a +1 term from `tickDamage`.
- room-bound.ts: `taken` adds `fights x perFight`; `charged(fights)` used in the first sum too; Infinity for an unknown or NaN
  pull worth and for a magazine under one pull.
- `steadyRoomCeiling` exported (mostSteadyRoom = mostRoomScore of it). New tests/room-bound-steps.test.ts (8 tests, 1.5 s).
- docs/room-bound.md new; docs/formulas.md section 14 step 5 reworded.

#### Proven (from the code, given the assumptions in docs/room-bound.md)
Steps 1 (damage taken), 3 (straight lines, envelope, the two step lengths), 4 (Heat), 6 (all fights, knapsack), 7 (how many
enemies), 8 (score). The two hand-made step claims hold: a step is at most max(0.5, t / 8) by `stepEnd`, and 48 steps end past
173 s for every Status Duration from 0.1x to 40x (replica scanned in 0.3% steps; scratch script, not kept). The fallbacks for
every excluded case were read in the code (table in the doc).

#### Measured only
- Attack after the repair (attack.ts, CPU seconds as budget, logs/attack.txt): seeds 5 and 6, kinds all, weak, falloff, blast,
  gasblast, spread, chain, stacks, bypass: 15,784 rooms with a bound, 620 of them with spread kills, none over the bound
  (highest 0.99999). Step checks, none broken: direct up to 0.9998 of the ceiling, Electricity 0.992, Blast 0.999999,
  Gas 0.55. Before the repair: seeds 1 to 3, Blast broken as above, everything else unbroken.
- Mutations (mutate.sh, logs/mutations.txt), 18 against the fast tests: 11 caught, 7 survived. Of the survivors the random
  attack catches M10 (Electricity halved) and M16 (direct at the shortest length) within 15 CPU seconds.

#### Open (the bound must stay off until these are closed)
1. **A1, inherited from #407:** "the ceiling's hit is at least every step's hit", per layer and per status. Argued in
   formulas.md, measured here (tight to 0.9998), not proven by anyone in this review.
2. **Mutations M1 (no longest step) and M2 (nothing left undone at a kill) survive tests and 15 s of attack.** The allowances
   are sound, but no test shows they are needed. M12 (envelope without idle), M13 (chain sphere), M15 (radius 10% short) survive
   the fast tests and were not tried against the attack.
3. **A4:** no crit-only forced Blast or Gas proc in the data. Not checked.
4. **A2:** on-kill stacks between 0 and the cap, and the mean stacks of long fights. Assumed as in #407; no break in 3,313 cases.
5. Whole-room spread coverage is still thin: 620 rooms with spread kills. The step checks cover spread by the million, the
   knapsack and the neighbour counts only through those rooms and four hand-made tests.
6. The Blast ceiling between knots (fire rate / sustained rate) is loose for small magazines; the room's own extension of
   Blast past a kill (`blastBy`) and the early burn death (`diesAt`) look like model flaws. Not touched: they change scores.
7. The two slow tests of tests/room-bound.test.ts (walk, verifyPruning) were not run. The full suite was not run. ESLint on
   the touched files: 10 errors left, 8 older; mine are two inverted comparisons in room-bound.ts kept on purpose (NaN) and the
   complexity of the test helper `worstOf`.
8. Power after the repair was not re-measured: Gas ceilings are higher (about 3x a pull instead of 2x), Blast with falloff much higher.

#### Scripts added here (prefix with `free-cpus mem-cap 3G`)
- `node attack.ts <seed> <cpu seconds> <all|low|high|weak|spread|gas|gasblast|elec|blast|bypass|chain|stacks|falloff>`; SHOW=1 prints the worst case of each step.
- `node hunt-blast.ts <seed> <cpu seconds> <pushed|real>`: whole rooms through the Blast step.
- `bash mutate.sh`: the 18 mutations; restores the files itself. `debug-blast.ts <seed> <kind> <call>` replays one case.
- gen.ts: the shared seeded case generator.

---

### Early stop for mission searches: handover (2026-12-24)

State: a bound exists, is implemented, and was never broken in about 20,700 random rooms. The proof is written but only its
author has checked it. It is **off by default**: `WFCALC_ROOM_BOUND=1` switches it on (`roomBoundOn` in src/engine/pruning.ts).

- Branch `research/room-bound`, from 8ac96ee. Nothing pushed.
- Code: `src/engine/room-bound.ts` (the sum), `mostPerPull` / `weigh` in `run-bound.ts`, `mostSteadyRoom` / `spreadCeilings` in
  `damage.ts`, `roomBelow` in `pruning.ts`, called from `makePricer` (bruteforce.ts: walk, set walk, riven picker) and
  `evaluateOrder` (search.ts). Short proof: docs/formulas.md section 14, "A room that cannot be good enough".

#### The mission score, exactly
All in src/engine/room.ts unless named.
- One layout, `Layout.result`: `rate = K + p`, or `60 K / t` when the room was emptied (only with `respawn: null`) or hit 20,000 kills.
  `score = rate x (1 + 1e-4 x idle / 60)`, or -Infinity when rate is 0.
- `p` (`shoot`): `min(1 - 1e-9, dealtBy(60 - t) / x)`, `x = left / falloff`. With burns (`shootBurning`): `1 - left / whole`.
- `runRoom`: mean over the layouts (seeds seed, seed + 1, ...) of `max(0, score)`, then `roomScore`: with any kill
  `max(mean, 1 / layouts)`; without one `mean / (2 x layouts)`.
- `blendRoom` mixes two rooms for timed buffs. The search multiplies by a tie-break of at most 1 (`objectiveValue`, bruteforce.ts).
- Fight time: `max(curve.timeFor(x), 1 / fire rate)`. The curve is the one whose start phase is nearest (`curveAt`).
- `KnotCurve`: a target at full health is always answered by the knot above alone (the knot below holds less than x). Only
  pre-damaged targets get a mean of two times.

#### Proof, step by step (steady rooms)
Notation: r fire rate, s sustained pulls/s, i seconds of a cycle without fire, f range falloff (at most 1), T length of a fight.
1. Every enemy's health counts 1. A dead one lost all of it. The last target lost 1 - l to spread and p l to shots, together at
   least p. So `K + p <=` all health taken, by shots and spread.
2. A fight that takes l off its target deals `x = l / f` enemies. With layer weights w, a pull is worth at most `a + b T` (as #407,
   `pullCeiling`, statuses at their caps). A share x costs at least `x c`: c is the minimum over the prefixes Overguard,
   +shields, +health of cost per point, times all pools. Toxin past the shields: also Overguard + health alone, and the shields
   get weight `w_health x health / all pools`, so their first points are not free. The 0.1% left at a kill costs at most x times its
   value for one enemy, because it only enters the last step's chord with share <= x / knot scale. Scaled pools scale everything.
3. The room reads straight lines between steps. Both ends satisfy (2) with T at the step's end, so the line does. Hence
   T + longestStep in `mostPerPull`, and a concave pull count `P(T) = min(r T, s (T + i))`, which is >= any start phase's.
   A mean of two knot times is at least the smaller, which satisfies the same.
4. v(T) = (a + b T) / c grows with T. Take the first grid length T* with `P(T*) v(T*) f >= 1`. Shorter fights: v smaller. Longer:
   the fight takes at most 1 anyway. So `min(1, P(T) f v(T*))` bounds every fight.
5. Spread per pull and neighbour, times f: Electricity (3 m) and Blast x10 (5 m) whole; Gas whole, twice, at 5.7 m. Neighbours
   are counted over all spots spawned so far, dead or alive. Chain: `spent = target.left`, a fixed multiple per target.
6. n fights share 60 s, so pulls `<= min(60 r, s (60 + n i))` plus the kill-root credit. Fractional knapsack over the targets.
7. If the sum over the first count + N spots is below N, the room makes fewer than N kills: everything dealt up to the event that
   would pass N was paid with those spots. Then n <= K + 1 and the sum is repeated with the smaller K. Each round holds alone.
8. Mean of the layouts' bounds, at least 1 / layouts, times (1 + 1e-4)(1 + 1e-6).

Conditions: `pricedOnce`, `killsAtAnyStacks` (a fight that never ends reports progress at a rate the ceiling does not cover), no
attenuation, crit multiplier >= 1, no bonus for not critting. Respawn null: nothing said if the sum reaches the count.
Assumed, as in #407: on-kill stacks count at their cap.

#### Please check these first
- Gas (5): I did not prove the exact sum of in-fight ticks and leftover cloud. The doubling is generous (I estimate about 1.17x is
  needed), but the merged `+1` per tick is not linear in procs (`plusOne` in dot.ts), and Tau procs change the proc rate.
- Blast: `pending` and `bursting` (`blendBlast`) are each at most pulls x burst, using P(T) >= 1 because T >= 1 / r.
- (3): `longestStep` covers every step up to 60 s, and the fight's 48 steps reach 60 s. I worked both out by hand, no test.
- (2): the claim about the 0.1% on pre-damaged targets, and the prefix minimum with Toxin past the shields.
- The on-kill cap assumption for fights read by the room, and that `killsAtAnyStacks` excludes every never-ending fight.

#### Measured only (not proof)
- logs/stress.txt: six runs, 20,739 rooms with a claim, none over the bound. Random weapons, mods, enemies, levels 1 to 300, pushed
  magazines, reloads, status. Highest score / bound is about 1.0000, in rooms limited by reach. Only 546 had spread kills.
- logs/walk.txt, `runShard` pruned against full, kept builds identical (24,310 combinations, keep 100, Heavy Gunner 150). CPU
  time, one run each on a busy PC, so rough: Soma Prime 41,971 of 44,157 given up, 30.1 s against 360.0 s; Lanka 39,005 of 44,157,
  42.8 s against 262.5 s. Hek, Amprex, Lex Prime vs Corpus Tech and a no-respawn room were stopped before they finished.
- power.ts, 100 random builds each, dropped / really below a floor of 8: Soma Prime 88/97, Lanka 91/99, Lex Prime 70/99,
  Amprex 71/96, Hek 67/94. The floor of 8 is a guess; a real search keeps 800 by default, so its floor is lower than with keep 100.
- The bound costs about 0.4 ms a build (bound-prof.ts).

#### Counterexamples and dead ends
- `#407's K + 1` (sustained rate over 60 s) is not a proof. When 10 kills fit in one magazine no curve has a reload, so the room
  never reloads and can beat it. Reasoned from `curveAt`, not reproduced; a fast-killing 200-round weapon should show it.
- Explosions and swings: implemented, sound as far as I checked, useless. Dropped 0 of 40 (Kuva Bramma) and 14 of 77 (Nikana Prime) below
  a floor of 8, and cost more CPU than the rooms. Overkill on a whole pack is counted. `explosions-and-swings-tried.patch`.
- Status ramp by pulls fired so far (`ramp-stages-tried.patch`): valid idea, 1 more build of 60 dropped at a floor of 8. Not worth it.
- Greedy "kills in order" arguments: faster kills change which targets are alive, so kills are not monotone in fight times.

#### Not done
- Mutation checks (break the bound on purpose, see each test fail): none run.
- tests/room-bound.test.ts: 10 fast tests pass. The walk test passed but took 179 s on two busy CPUs. The verifyPruning test over two
  enemies has never finished. Both need smaller trees. The rest of the test suite and ESLint were not run on this branch.
- Simulated final order: still unpruned for missions. `KillSimulation.ceiling` adds damage without pulls (`free`, `perSecond`), which
  needs a per-fight and a per-second term in (6); `mostPerPull` returns Infinity for it. I expect little: an order only has to beat
  the same build's best order, and the bound is often 2x too high.
- Giving up between knot runs: not tried.

#### Next steps I would take
1. Review the proof, "please check" first. 2. Shrink the two slow tests, run mutations, the suite and ESLint. 3. Finish the walks
that were stopped, plus an all-rounder set. 4. Only then remove the switch. 5. For melee and moving shotguns a lower bound on travel
time; after the unscaled run its phases are known, which could replace "every fight starts with a full magazine".
6. Exact saving, no bound: a step's hit does not depend on the pool size, so knot runs could share step hits (`RunSteps.hits`).

#### Scripts (this folder; prefix with `free-cpus mem-cap 3G`)
- `node stress.ts <seed> <cpu seconds> <all|low|high|spread|bypass|chain>` appends to logs/stress.txt.
- `node power.ts <weapon> <pool> <samples> [enemy] [level] [floors]`; SHOW=1 or TYPES=20 prints builds.
- `WFCALC_ROOM_BOUND=1 node walk.ts <weapon> <pool> <keep> [enemy] [level] [json]` compares whole walks, appends to logs/walk.txt.
- `node bound-prof.ts <weapon>`: ms per bound. `node dist.ts <weapon> <pool> <samples>`: score spread; TOP=1 adds a slow ttk walk.
- Benchmark, old and new in turns (A B B A), CPU time: 
  `perf stat -e task-clock node src/cli.ts ...` was not worked out. Use walk.ts, or run the same mission search with
  `WFCALC_ROOM_BOUND=0` and `=1` under `perf stat -e task-clock`.

---

## Appendix I. Scripts behind appendices A and B

Kept as they were run. They need the code of their branch, and `e1.ts` also a prototype that is not in any branch.

### a1-attack.ts

```ts
// Attack on the run bound (#407) through the split of one pull's ticks over two layers (question 4).
// node attack-a1.ts <tree> <seed> <cpu seconds> [kind]
const [tree, seedArg, budgetArg, kind = 'split'] = process.argv.slice(2);
const { loadSnapshot } = await import(`${tree}/src/data.ts`);
const { scaleTarget } = await import(`${tree}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${tree}/src/engine/build.ts`);
const { hitEnemy, fewestRunSeconds } = await import(`${tree}/src/engine/damage.ts`);
const snapshot = loadSnapshot();

let seed = Number(seedArg) * 7919 + 13;
const rnd = (): number => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const of = <T,>(list: T[]): T => list[Math.floor(rnd() * list.length)];
const logU = (lo: number, hi: number): number => Math.exp(Math.log(lo) + rnd() * (Math.log(hi) - Math.log(lo)));

const both: any[] = [];
for (const enemy of Object.values(snapshot.enemies) as any[]) {
  try { const s = scaleTarget(snapshot, {}, enemy, 50); if (s.shield > 0 && s.armor > 0 && !(s.overguard > 0)) both.push(enemy); } catch { /* skip */ }
}
const ratio = (e: any): number => { const x = scaleTarget(snapshot, {}, e, 50); return x.shield / x.health; };
const shieldy = [...both].sort((a, b) => ratio(b) - ratio(a)).slice(0, 14);
console.log('most shield per health:', shieldy.map((e) => `${e.name} ${ratio(e).toFixed(2)}`).join(', '));
console.log('shielded and armoured enemies:', both.length, both.slice(0, 12).map((e) => e.name).join(', '));
const base = resolveBuild(snapshot, { weapon: 'Braton', mods: [] });
const guns = (Object.values(snapshot.weapons) as any[]).filter((w) => !/exalted|modular|melee/i.test(w.category));
const mods = Object.values(snapshot.mods) as any[];
const { rollableStats } = await import(`${tree}/src/engine/riven.ts`);
const rivenGuns = guns.filter((w) => { try { return rollableStats(snapshot, w).negatives.some((a: any) => a.id === 'status-duration'); } catch { return false; } });
const withElement = (element: string): any[] => mods.filter((m) => (m.effects ?? []).some((e: any) => e.target === 'element' && e.element === element && e.value > 0));
const elecMods = withElement('electricity'); const heatMods = withElement('heat'); const toxinMods = withElement('toxin');
const statusMods = mods.filter((m) => (m.effects ?? []).some((e: any) => (e.target === 'statusChance' || e.target === 'statusDamage') && e.value > 0));
let skipped = 0;
const slowGuns = rivenGuns.filter((w) => { try { const b = resolveBuild(snapshot, { weapon: w.name, mods: [] }); return b.magazineSize <= 4 && b.reloadTime >= 1; } catch { return false; } });
console.log('slow guns', slowGuns.length);
const coldMods = withElement('cold');
const longGuns = rivenGuns.filter((w) => { try { const b = resolveBuild(snapshot, { weapon: w.name, mods: [] }); return b.magazineSize / b.fireRate + b.reloadTime >= 2.5 && b.magazineSize / b.fireRate <= 2.5; } catch { return false; } });
console.log('long guns', longGuns.length);
console.log('riven guns', rivenGuns.length, 'elec mods', elecMods.length, 'heat', heatMods.length, 'toxin', toxinMods.length, 'status', statusMods.length);

const start = process.cpuUsage();
const spent = (): number => { const u = process.cpuUsage(start); return (u.user + u.system) / 1e6; };
let closest = 0; let cases = 0; let priced = 0; let broken = 0; let worst = 0; let worstCase: any = null;
const earlyTypes = ['electricity', 'gas'];
const lateTypes = ['slash', 'toxin', 'blast'];
while (spent() < Number(budgetArg)) {
  cases++;
  const enemy = (kind === 'riven' || kind === 'scan' || kind === 'scan2') && rnd() < 0.5 ? of(shieldy.filter((e) => !e.boss)) : of(both);
  const level = Math.floor(logU(1, 300));
  let scaled: any;
  try { scaled = scaleTarget(snapshot, { steelPath: rnd() < 0.2 }, enemy, level); } catch { continue; }
  const sameSet = of([earlyTypes, ['slash', 'toxin']]);
  const early = kind === 'blastslash' ? 'blast' : kind === 'same' ? sameSet[0] : kind === 'one' ? of([...earlyTypes, ...lateTypes]) : of(earlyTypes);
  const late = kind === 'blastslash' ? 'slash' : kind === 'split' ? of(lateTypes) : kind === 'same' ? sameSet[1] : kind === 'one' ? early : of([...earlyTypes, ...lateTypes, 'heat']);
  const share = 0.05 + 0.9 * rnd();
  const total = logU(1, 1e4);
  const perProjectile: any = { [early]: total * share };
  perProjectile[late] = (perProjectile[late] ?? 0) + total * (1 - share);
  const push = {
    damage: { perProjectile, projectileTotal: total },
    statusChance: of([0.5, 1, 1, 2, 4]), multishot: 1, critChance: 0,
    dotSeed: total * logU(0.1, 300),
    statusDurationBonus: of([0, 0, 0, -0.2, -0.4, -0.55, -0.7, -0.85]),
    magazineSize: of([1, 1, 2, 3, 6, 12]), fireRate: of([1, 3, 10, 30]), reloadTime: of([0.6, 1, 2, 3, 4, 6, 8]), spoolSeconds: 0,
  };
  if (kind === 'blastslash') { push.statusDurationBonus = 0; push.reloadTime = of([1, 1.5, 2, 2.5, 3, 4]); }
  let build: any = { ...base, ...push };
  let real: any = null;
  if (kind === 'real') {
    const weapon = of(guns);
    const list = new Set<string>();
    const want = Math.floor(rnd() * 9);
    for (let k = 0; k < 40 && list.size < want; k++) { const mod = of(mods); try { resolveBuild(snapshot, { weapon: weapon.name, mods: [...list, mod.name].map((name: string) => ({ name })) }); list.add(mod.name); } catch { /* no fit */ } }
    real = { weapon: weapon.name, mods: [...list].map((name) => ({ name })) };
    try { build = resolveBuild(snapshot, real); } catch { continue; }
  }
  if (kind === 'riven' || kind === 'scan' || kind === 'scan2') {
    const weapon = kind === 'scan2' ? of(longGuns) : kind === 'scan' ? (rnd() < 0.6 ? snapshot.weapons[of(['Exergis', 'Tigris Prime', 'Sancti Tigris', 'Tigris', 'Evensong'])] : of(slowGuns)) : of(rivenGuns);
    const pick = (pool: any[], list: Set<string>): void => { for (let k = 0; k < 12; k++) { const mod = of(pool); try { resolveBuild(snapshot, { weapon: weapon.name, mods: [...list, mod.name].map((name: string) => ({ name })) }); list.add(mod.name); return; } catch { /* no fit */ } } };
    const list = new Set<string>();
    if (kind === 'scan2') { if (rnd() < 0.8) { pick(heatMods, list); pick(coldMods, list); } if (rnd() < 0.4) list.add('Hunter Munitions'); }
    else if (rnd() < 0.5) pick(elecMods, list); else { pick(heatMods, list); pick(toxinMods, list); }
    if (rnd() < 0.6) pick(statusMods, list);
    if (rnd() < 0.6) pick(statusMods, list);
    const extra = Math.floor(rnd() * 4);
    for (let k = 0; k < extra; k++) pick(mods, list);
    const stats = of([['status-chance', 'damage'], ['status-chance', 'multishot'], ['status-chance', 'damage', 'multishot'], ['damage', 'multishot', 'slash'], ['status-chance', 'slash']]);
    real = { weapon: weapon.name, mods: [...list].map((name) => ({ name })), riven: { stats, malus: 'status-duration', roll: of([0.9, 1, 1.1]) } };
    if (kind === 'scan2') real.riven = { stats: of([['status-chance', 'damage'], ['status-chance', 'multishot'], ['status-chance', 'slash']]), roll: 1 };
    if (rnd() < 0.3 && weapon.modes?.length) real.mode = of(weapon.modes as any[]).name;
    try { build = resolveBuild(snapshot, real); } catch { continue; }
    const share = (type: string): number => (build.damage.perProjectile[type] ?? 0) / (build.damage.projectileTotal || 1);
    if (kind === 'scan2' ? !((share('blast') > 0 || build.forcedProcs.some((p: any) => p.type === 'blast')) && (share('slash') > 0 || build.forcedProcs.some((p: any) => p.type === 'slash'))) : !(build.statusDurationBonus < -0.34) || !(share('slash') > 0 || build.forcedProcs.some((p: any) => p.type === 'slash')) || !(share('electricity') > 0 || share('gas') > 0)) { skipped++; continue; }
  }
  if (kind === 'scan' || kind === 'scan2') {
    const steelPath = rnd() < 0.3;
    const killsS = of([2, 2, 3]);
    const builds: { roll: number; build: any }[] = [];
    for (let i = 0; i <= 10; i++) { const roll = 0.9 + 0.02 * i; try { builds.push({ roll, build: resolveBuild(snapshot, { ...real, riven: { ...real.riven, roll } }) }); } catch { /* skip */ } }
    const at = (b: any, level: number): any => { try { const sc = scaleTarget(snapshot, { steelPath }, enemy, level); return { sc, hit: hitEnemy(snapshot, b, sc, { steadyStatus: true, kills: killsS }) }; } catch { return null; } };
    for (const most of [1, 2, 3]) {
      let lo = 1; let hi = 400;
      const first = at(build, 1);
      if (!first || first.hit.timeToKill === null || first.hit.shotsToKill > most + 1e-6) continue;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; const r = at(build, mid); if (r && r.hit.timeToKill !== null && r.hit.shotsToKill <= most + 1e-6) lo = mid; else hi = mid; }
      for (let level = Math.max(1, lo - 3); level <= lo + 1; level++) for (const candidate of builds) {
        const r = at(candidate.build, level);
        if (!r || r.hit.timeToKill === null || !(r.hit.timeToKill > 0)) continue;
        const secondsS = r.hit.timeToKill * killsS;
        priced++;
        const b = fewestRunSeconds(snapshot, candidate.build, r.sc, { steadyStatus: true, kills: killsS, limit: Math.max(8.5, secondsS * 2) });
        if (b / secondsS > closest) closest = b / secondsS;
        if (b / secondsS - 1 > 1e-9) {
          broken++;
          const gave = hitEnemy(snapshot, candidate.build, r.sc, { steadyStatus: true, kills: killsS, giveUpSeconds: secondsS * 1.0005 });
          const repro = { enemy: enemy.name, level, steelPath, shield: r.sc.shield, health: r.sc.health, armor: r.sc.armor, real: { ...real, riven: { ...real.riven, roll: candidate.roll } }, kills: killsS, seconds: secondsS, bound: b, gaveUp: gave.gaveUp === true, pullsPerKill: r.hit.shotsToKill, duration: candidate.build.statusDurationBonus, mag: candidate.build.magazineSize, reload: candidate.build.reloadTime, fireRate: candidate.build.fireRate };
          if (b / secondsS - 1 > worst || !worstCase) { worst = b / secondsS - 1; worstCase = repro; }
          if (broken <= 6) console.log('BROKEN', JSON.stringify(repro));
        }
      }
    }
    continue;
  }
  const kills = of([2, 2, 3, 5, 10]);
  let hit: any;
  try { hit = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills }); } catch { continue; }
  if (hit.timeToKill === null || !(hit.timeToKill > 0) || !Number.isFinite(hit.timeToKill)) continue;
  const seconds = hit.timeToKill * kills;
  if (seconds > 600) continue;
  priced++;
  const limit = seconds * 1.0005;
  const bound = fewestRunSeconds(snapshot, build, scaled, { steadyStatus: true, kills, limit: Math.max(8.5, seconds * 2) });
  const over = bound / seconds - 1;
  if (bound / seconds > closest) closest = bound / seconds;
  if (over > 1e-9) {
    broken++;
    const gave = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills, giveUpSeconds: limit });
    const repro = { enemy: enemy.name, level, steelPath: scaled.steelPath, shield: scaled.shield, health: scaled.health, armor: scaled.armor, push: real ? undefined : push, real, kills, seconds, bound, limit, gaveUp: gave.gaveUp === true, pullsPerKill: hit.shotsToKill };
    if (over > worst || !worstCase) { worst = over; worstCase = repro; }
    if (broken <= (kind === 'real' || kind === 'riven' ? 6 : 2)) console.log('BROKEN', JSON.stringify(repro));
  }
}
console.log(JSON.stringify({ kind, seed: Number(seedArg), cases, skipped, priced, broken, worst, closest }));
if (worstCase) console.log('WORST', JSON.stringify(worstCase));
```

### Notes on the scripts

#### Scripts behind docs/picker-fight-bounds.md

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

### e1.ts

```ts
// Attack on claims 1 and 2 as prototyped (shadow): a run that fits S must not be called impossible.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const G = globalThis as any; G.REPAIR = process.env.REPAIR;
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
const killsList: number[] = JSON.parse(process.argv[5] ?? '[2,5,10]');
const wrong: Record<string, number> = {}; const said: Record<string, number> = {}; let runs = 0; const worst: Record<string, any> = {};
const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  for (const [enemy, levels] of targets) for (const level of levels) {
    const plainT = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level); const scaled = process.env.OG && level % 2 === 0 ? { ...plainT, overguard: plainT.health * Number(process.env.OG) } : plainT;
    for (const kills of killsList) {
      if (Date.now() - start > 50_000) break outer;
      const options = { steadyStatus: true, kills, input };
      const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
      if (timeToKill === null || !(timeToKill > 0)) continue;
      const R = kills * timeToKill;
      for (const share of [1 + 1e-7, 1.02, 1.1, 1.3, 1.6]) {
        G.C.shadow = undefined;
        const hit = hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: share * R });
        const a = G.C.shadow; runs++;
        if (!a) continue;
        for (const k of Object.keys(a)) if (a[k]) { said[k] = (said[k] ?? 0) + 1; wrong[k] = (wrong[k] ?? 0) + 1; if (!worst[k] || share > worst[k].share) worst[k] = { share, weapon, mods: names.join('+'), enemy, level, kills, perKill: timeToKill }; }
      }
      // What the claims say at half the time: how often they bite (sanity that they are not vacuous).
      G.C.shadow = undefined; hitEnemy(snapshot, build, scaled, { ...options, giveUpSeconds: 0.7 * R }); const b = G.C.shadow;
      if (b) for (const k of Object.keys(b)) if (b[k]) said['at0.7:' + k] = (said['at0.7:' + k] ?? 0) + 1;
    }
  }
}
console.log(JSON.stringify({ runs, wrong })); for (const k of Object.keys(worst)) console.log(k, JSON.stringify(worst[k])); console.log(JSON.stringify(said));
```

### e3.ts

```ts
// Attack on claim 3: every fight of a run against the fight from a full magazine.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, magazineCycle, statusProcs } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
const PH = Number(process.argv[5] ?? 24);
function gridOf(heat: boolean, duration: number, upTo: number): number[] {
  const breaks = [...(heat ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y);
  const out = [0]; let t = 0, step = 0.05;
  for (let i = 0; i < 48 && t < upTo; i++) { const length = Math.min(step, Math.max(0.05, t), Math.max(0.5, t / 8)); t = Math.min(t + length, breaks.find((x) => x > t + 1e-9) ?? Infinity); step *= 1.6; out.push(t); }
  return out;
}
const stat: any = {}; const worst: any = {};
const bump = (k: string, rel: number, what: any) => { stat[k] = (stat[k] ?? 0) + 1; if (!worst[k] || rel > worst[k].rel) worst[k] = { rel, ...what }; };
let fights = 0, cases = 0; const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  const cycle = magazineCycle(build); if (!Number.isFinite(cycle)) continue;
  const idle = Math.max(0, build.spoolSeconds) + Math.max(0, build.reloadTime); const fire = cycle - idle;
  const cold = statusProcs(build).some((p: any) => p.type === 'cold' && p.procs > 0) || names.some((n) => /Cryo|Frigid|Frost|Cold|Chill/.test(n));
  const duration = 1 + Math.max(-0.9, build.statusDurationBonus);
  for (const [enemy, levels] of targets) for (const level of levels) {
    if (Date.now() - start > 50_000) break outer;
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const one = (phase: number) => hitEnemy(snapshot, { ...build, startPhase: phase }, scaled, { steadyStatus: true, kills: 1, input }).timeToKill;
    const T0 = one(0); if (T0 === null || !(T0 > 0)) continue;
    const full = hitEnemy(snapshot, build, scaled, { steadyStatus: true, at: Infinity, input });
    const heat = full.dot.some((e: any) => e.type === 'heat' && e.procsPerSecond > 0);
    const grid = gridOf(heat, duration, T0);
    const end = grid.find((g) => g >= T0 * (1 - 1e-9)) ?? Infinity;
    const inside = end <= fire * (1 + 1e-12);
    const floor = inside ? T0 : Math.max(0, ...grid.filter((g) => g <= Math.min(fire, T0)));
    cases++;
    const tag = (cold ? 'cold' : 'nocold') + (idle < 0.5 ? ',short' : ',long');
    for (let k = 1; k <= PH; k++) {
      const phase = k <= PH - 4 ? (cycle * k) / (PH - 3) * 0.999 : [fire - 1e-3, fire, fire + idle / 2, cycle - 1e-3][k - PH + 3];
      const T = one(phase); fights++; if (T === null) continue;
      const what = { weapon, mods: names.join('+'), enemy, level, phase, T, T0, floor, fire, idle };
      if (T < floor * (1 - 1e-6) - 1e-9) bump(`BELOW FLOOR ${tag}`, 1 - T / floor, what);
      if (T < T0 * (1 - 1e-6)) bump(`faster than fresh ${tag} ${inside ? 'inside first magazine' : 'past first magazine'}`, 1 - T / T0, what);
    }
    bump(`cases ${tag} ${inside ? 'inside' : 'past'}`, 0, {});
  }
}
console.log(JSON.stringify({ cases, fights, stat }));
for (const k of Object.keys(worst)) if (!k.startsWith('cases')) console.log(k, JSON.stringify(worst[k]));
```

### e4.ts

```ts
// Claim 3 with on-kill stacks: every fight of a run of 10 against the full-magazine fight at capped stacks.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, magazineCycle, statusProcs } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const { runKillSources } = await import(`${root}/src/engine/arcanes.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
function gridOf(heat: boolean, duration: number, upTo: number): number[] {
  const breaks = [...(heat ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y);
  const out = [0]; let t = 0, step = 0.05;
  for (let i = 0; i < 48 && t < upTo; i++) { const length = Math.min(step, Math.max(0.05, t), Math.max(0.5, t / 8)); t = Math.min(t + length, breaks.find((x) => x > t + 1e-9) ?? Infinity); step *= 1.6; out.push(t); }
  return out;
}
const stat: any = {}; const worst: any = {};
const bump = (k: string, rel: number, what: any) => { stat[k] = (stat[k] ?? 0) + 1; if (!worst[k] || rel > worst[k].rel) worst[k] = { rel, ...what }; };
const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input: any = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch (e) { console.log('skip', weapon, names.join('+'), String(e).slice(0, 80)); continue; }
  if (!pricedOnce(snapshot, input, build)) { bump('not priced once', 0, {}); continue; }
  const run = runKillSources(snapshot, input, build);
  if (!run.length) { bump('no on-kill source', 0, {}); continue; }
  const capInput = { ...input, sourceStacks: Object.fromEntries(run.map((s: any) => [s.name, Math.max(s.stacks, s.cap ?? s.stacks)])) };
  const cap = resolveBuild(snapshot, capInput);
  const cycle = magazineCycle(cap); const finite = Number.isFinite(cycle);
  const idle = Math.max(0, cap.spoolSeconds) + Math.max(0, cap.reloadTime); const fire = finite ? cycle - idle : Infinity;
  const cold = statusProcs(cap).some((p: any) => p.type === 'cold' && p.procs > 0);
  const duration = 1 + Math.max(-0.9, cap.statusDurationBonus);
  for (const [enemy, levels] of targets) for (const level of levels) {
    if (Date.now() - start > 50_000) break outer;
    const scaled = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const T0 = hitEnemy(snapshot, { ...cap, startPhase: 0 }, scaled, { steadyStatus: true, kills: 1, input: capInput }).timeToKill;
    if (T0 === null || !(T0 > 0)) continue;
    const full = hitEnemy(snapshot, cap, scaled, { steadyStatus: true, at: Infinity, input: capInput });
    const heat = full.dot.some((e: any) => e.type === 'heat' && e.procsPerSecond > 0);
    const grid = gridOf(heat, duration, T0);
    const end = grid.find((g) => g >= T0 * (1 - 1e-9)) ?? Infinity;
    const inside = end <= fire * (1 + 1e-12);
    const floor = inside ? T0 : Math.max(0, ...grid.filter((g) => g <= Math.min(fire, T0)));
    const collect: any[] = [];
    const hit = hitEnemy(snapshot, build, scaled, { steadyStatus: true, kills: 10, input, collect });
    if (hit.timeToKill === null) continue;
    const tag = `${cold ? 'cold' : 'nocold'} ${inside ? 'inside' : 'past'}`;
    bump(`runs ${tag}`, 0, {});
    for (const [i, { hit: f }] of collect.entries()) {
      if (f.timeToKill === null) continue; bump('fights', 0, {});
      const what = { weapon, mods: names.join('+'), enemy, level, fight: i, T: f.timeToKill, T0, floor, fire, sources: run.map((s: any) => `${s.name} ${s.stacks}/${s.cap}`).join(',') };
      if (f.timeToKill < floor * (1 - 1e-6) - 1e-9) bump(`BELOW FLOOR ${tag}`, 1 - f.timeToKill / floor, what);
      if (f.timeToKill < T0 * (1 - 1e-6)) bump(`faster than capped fresh ${tag}`, 1 - f.timeToKill / T0, what);
    }
  }
}
console.log(JSON.stringify(stat));
for (const k of Object.keys(worst)) if (/BELOW|faster/.test(k)) console.log(k, JSON.stringify(worst[k]));
```

### e5.ts

```ts
// Question 4: main's bound (max over the layers of the summed DoT) against real runs, Electricity + Slash on shields + armour, small Overguard.
const root = process.argv[2];
const { loadSnapshot } = await import(`${root}/src/data.ts`);
const { scaleTarget } = await import(`${root}/src/engine/bruteforce.ts`);
const { resolveBuild } = await import(`${root}/src/engine/build.ts`);
const { hitEnemy, fewestRunSeconds } = await import(`${root}/src/engine/damage.ts`);
const { pricedOnce } = await import(`${root}/src/engine/pruning.ts`);
const snapshot = loadSnapshot();
const sets: [string, string[][]][] = JSON.parse(process.argv[3]);
const targets: [string, number[]][] = JSON.parse(process.argv[4]);
let runs = 0, wrong = 0, tight = Infinity; let worst: any = null; const start = Date.now();
outer: for (const [weapon, modSets] of sets) for (const names of modSets) {
  const input = { weapon, mods: names.map((name) => ({ name })) };
  let build: any; try { build = resolveBuild(snapshot, input); } catch { console.log('skip', weapon, names.join('+')); continue; }
  if (!pricedOnce(snapshot, input, build)) continue;
  for (const [enemy, levels] of targets) for (const level of levels) for (const og of [0, 0.02, 0.2]) {
    const plain = scaleTarget(snapshot, {}, snapshot.enemies[enemy], level);
    const scaled = og ? { ...plain, overguard: plain.health * og } : plain;
    for (const kills of [2, 3, 5, 10]) {
      if (Date.now() - start > 50_000) break outer;
      const options = { steadyStatus: true, kills, input };
      const { timeToKill } = hitEnemy(snapshot, build, scaled, options);
      if (timeToKill === null || !(timeToKill > 0)) continue;
      const seconds = kills * timeToKill; runs++;
      for (const share of [1 + 1e-9, 1.2, 3]) {
        const proven = fewestRunSeconds(snapshot, build, scaled, { ...options, limit: share * seconds });
        if (proven > 0) tight = Math.min(tight, seconds / proven);
        if (proven > seconds) { wrong++; if (!worst || proven / seconds > worst.ratio) worst = { ratio: proven / seconds, weapon, mods: names.join('+'), enemy, level, og, kills, seconds }; }
      }
    }
  }
}
console.log(JSON.stringify({ runs, wrong, closestRealOverProven: tight, worst }));
```

### repair.py

```python
"""The repaired tick counts of claim 2, as a patch to the prototype (the handover's shadow/src/engine/damage.ts).

Run in a copy of the repo whose src/engine/damage.ts is that prototype. REPAIR=heatonly or blastonly in the
environment of e1.ts switches one of the two off again; anything else leaves both on.
"""
p = 'src/engine/damage.ts'
s = open(p).read()
old = "const ticks = (e: any): number => Math.min(n * (e.type === 'heat' ? Math.max(e.ticks, T) : e.ticks), pullsIntegral(fresh, Math.max(0, T - DELAY[e.type])));"
new = """const MODE = (globalThis as any).REPAIR ?? 'both';
    let heatSum = 0; { let a = 0; for (const g of grid) { const b = Math.min(g, T); if (b > a && a >= 1 - 1e-9) heatSum += (b - a) * pullsBy(fresh, (a + b) / 2) * (1 + 1e-5); a = b; } }
    const ticks = (e: any): number => {
      const all = n * (e.type === 'heat' ? Math.max(e.ticks, T) : e.ticks);
      if (e.type === 'heat' && MODE !== 'blastonly') return Math.min(all, heatSum);
      if (e.type === 'blast' && MODE !== 'heatonly') return Math.min(all, 4 * pullsIntegral(fresh, Math.max(0, T - 1.5)));
      return Math.min(all, pullsIntegral(fresh, Math.max(0, T - DELAY[e.type])));
    };"""
assert old in s
open(p, 'w').write(s.replace(old, new))
```

### t48.mjs

```js
function t48(heat, duration) { const breaks = [...(heat ? [0.5 * duration, duration, 1.5 * duration, 2 * duration] : []), 1, 1.5, 1.75].sort((x, y) => x - y); let t = 0, step = 0.05; for (let i = 0; i < 48; i++) { const length = Math.min(step, Math.max(0.05, t), Math.max(0.5, t / 8)); t = Math.min(t + length, breaks.find((x) => x > t + 1e-9) ?? Infinity); step *= 1.6; } return t; }
let lo = Infinity, at; for (let d = 0.1; d <= 6; d += 0.001) { const v = t48(true, d); if (v < lo) { lo = v; at = d; } }
console.log('t48 no heat', t48(false, 1), 'heat d=1', t48(true, 1), 'min over d in [0.1,6]', lo, 'at', at);
```

---

## Appendix J. The GPU model's fights priced in several passes

Written 2027-01-01, from a research round of 2026-12-31. The code is `scoreOrder`, `scoreAmmo` and `scoreState` in `src/web/gpu-search.js` (the shader and its JS copy) and `src/engine/gpu-limits.ts`. All statements are about the reduced model, not about the game or the exact ranking.

### The passes

A reload buff is off until the first reload ends, so its share of the fight depends on how long the fight takes, which depends on the buff. The model prices the fight several times: pass 0 with the buff at its long-fight share `σ`, every later pass with its share `ρ(F)` of the seconds `F` the passes before it found. `ρ(F)` is between 0 and 1. The last pass gives the score.

For Primary Plated Round `σ = 1` (it lasts until the next reload), and it moves one channel, its seconds `D`. With `r` the fire rate, `q` the rounds a shot and `M` the magazine, the base damage bucket of a pass with share `s` is

    b(s) = 1 + base damage + compression + 0.15·sqrt(5·M)·min(1, s·D·r·q / M)

Arcane Awakening moves the base damage itself, also with `σ = 1`.

### Rule R: the first pass is a limit

**Conditions.** Every active reload slot has `σ = 1`, and moves only the base damage or Plated Round's seconds, upwards, by an amount that does not depend on the number of status types. No build-up arcane, no ammo buff on kill, no timed trait. And:

- H1. In every build of the pool: the sums `m` (damage multiplier), direct damage, status damage, faction damage and headshot multiplier are at least -100%. Compression, flat base damage `f`, the per-status part `o` of the base damage, weak point damage, every damage type but the physical ones, forced procs and Impact-proc chances are not negative.
- H2. The number of status types is at least 1, and no channel of H1 falls with it.
- H3. No build has a physical malus from a mod or riven, or the base damage without its per-status part is at least -100%, so `b ≥ o` in pass 0. (A Tau mod moves the modded part of a physical type into Bind, Marrow or Rend; a malus makes that type negative.)
- H4. The target's modifiers are at least -100%, and its shield, type and Overguard factors not negative.
- H5. No pause between two magazines is longer than 19 seconds.

`gpu-limits.ts` checks all but H5 for the whole pool: it adds up everything in the pool that lowers a channel, though no build holds all of it. H5 matters only for a fight that is still going after the grid's 48 steps, at least 173 seconds in.

**Claim.** Let `t*` be the start of the grid step in which pass 0 kills. Then no later pass scores more than `finish(t*)`, the score of a kill at `t*`, or than pass 0 itself where pass 0 ends without a root search.

**1. Damage.** A slot reaches `scoreState` only through `b`: the fire rate, magazine, reload, multishot, crit, status chance, durations and the time grid are the same in every pass. Let `c > 0` be the compression factor. The damage of a type is its share of the shape times

    g(b) = c·(A·((b - o)·(1 + m) + o) + F·max(0, b - o)),   A, F ≥ 0

and the base of the status ticks is `c·(base·((b - o)·(1 + m) + o) + f·(1 + m)·max(0, b - o))` times the sniper combo. The shares do not depend on `b`: every type scales with it, the rounding to 1/32 of the base included. By H1 both expressions rise with `b`. A later pass has a smaller or equal `b`. A state with no damage in total scores 0. Without a physical malus every type of the shape is at least 0, so that is where `g ≤ 0`. With one, H3 says `g ≥ 0` in pass 0, so a later pass has the same sign or scores 0. Either way a later pass that scores has every type at the same share and at most the same size. ∎

**2. Rates.** `layerDps` returns the damage a second on Overguard, shield and health and the part of Toxin that passes the shield. Procs, stacks, the armour left, Viral, Magnetic, Cold and the crit averages depend on the shares and not on the size. What is left is a sum of hits `max(k·damage, 0 or 1)` and ticks `(w·(k·base + 0 or 1) + p)·k'`, where all factors are not negative by H1, H2 and H4. So at every step of the grid all four rates of a later pass are at most those of pass 0, and so is health minus the Toxin part. ∎

**3. Pools.** At every grid time that pass 0 reaches alive, a later pass is alive too, with at least as much Overguard, shield and health. Overguard and shield: smaller rates on pools at least as large, so each layer lasts at least as long. Health: write `W` for the Toxin rate and `R ≥ W` for the health rate, `a` for the time spent on the shield or on health and `h ≤ a` for the time on health alone. What health has lost is the integral of `W` over `a` and of `R - W` over `h`. In the later pass both rates are at most as large, and both times at most as long because the layers before last longer. ∎

**4. Score.** So a later pass does not kill before `t*`, and `finish` falls with time: it counts the pulls fired by then, or the seconds, and both are the same function in every pass. The ends without a root search: under 0.1% of the pools left at the end of a step (the later pass has not killed inside that step, as pass 0 had not); the settled rates after 48 steps (the later pass is there too and needs at least as long); never kills (then neither does the later one). In the last two the time is counted in pulls, so a kill can be put at the start of the pause the grid stands in. That is before `t*` only if the pause is longer than the last step, which H5 rules out: the 48th step is at least 19.2 s long (all status durations from 0.1 to 20 times, tried in steps of 0.001). ∎

**Why `t*` and not the kill itself.** Inside the killing step each pass looks for the length at which the step's rates kill exactly at its end. That a weaker pass finds a later end is not proven for every mix of stacks and reloads. When pass 0 kills in the very first step, `t* = 0` says nothing and the order is priced in full.

**Use.** Pass 0 stops as soon as a kill at the current grid time is under the bar, like a last pass. If it ends and neither its score nor `finish(t*)` reaches the bar, the order is dropped.

### Rule S: the same fight again

If `s·D·r·q / M ≥ 1`, then `b(s) = b(1)`, and by step 1 the pass is pass 0: same rates, same kill. If that holds for `s = ρ(F0)`, pass 1 finds the same seconds as pass 0, so pass 2 gets the same share, and so on: the score is pass 0's. The code asks for 1.000001 instead of 1, against rounding.

### Build-up arcanes: the same limit, for two channels only

The shader also prices an order with full stacks first, then with the stacks the fight has, and drops it if the first score is under the bar (`upPrune`). Up to 2026-12-31 it did so for every arcane that only adds. **That was false** (#561). In the JS copy, builds of four mods, 1 and 10 kills, levels 30 and 150:

| Arcane adds | Builds that score higher with fewer stacks |
|---|---|
| fire rate (Arcane Velocity, Lex Prime) | 32 of 5,148, by up to 9.4% |
| fire rate (Arcane Acceleration, Grinlok) | 10 of 7,490, by up to 1.4% |
| reload speed (Arcane Momentum, Vectis Prime) | 11 of 7,490, by up to 0.3% |
| status chance (Primary Crux, Grinlok) | 4 of 7,490, by up to 3.6% |
| multishot and crit damage (Primary Blight, Primary Frostbite; Grinlok, Hek, Latron Prime, Vectis Prime) | 0 of 66,694 |
| base damage (Primary Deadhead, Arcane Fury, Cascadia Flare) | 0 of 21,700 |

With fire rate or reload speed the kill can land before a reload in the slower fight and after it in the faster one. Status chance moves how many procs land, and so does multishot, so the steps above do not hold for either, though no build was found for multishot.

How often a build was really lost depends on the limit. The shader used the first fight's own score until the change above, and lost 2 of 1,037 builds of a Grinlok search at a set bar. Since then it uses `finish(t*)`, which forgives a kill inside the same grid step. With that, 1 of 20,494 builds priced at their own bar is lost (Lex Prime, Arcane Velocity: Pathogen Rounds, Crack Shot, Scorch, Galvanized Shot), and none of 8,400 with Primary Crux or Primary Blight. So for status chance and multishot the limit is given up because it is not proven, not because a build was seen lost.

What is left is base damage and crit damage. For base damage steps 1 to 4 apply as they are. Crit damage reaches the score only through the average crit, which rises with it, so step 2 applies and the others follow. `stacksOnlyAddDamage` in `gpu-limits.ts` allows these two and nothing else.

### Rule T: the timed trait buff

With `on` and `plain` the scores with and without the buff and `s` its seconds, the uptime is `u = s·plain / (s·plain + 1)` and

    score = u·on + (1 - u)·plain = plain·(s·on + 1) / (s·plain + 1)

It is a weighted mean, so it is at most the larger of the two. For a fixed `on` it rises with `plain`, and it reaches a bar `B` exactly when `plain ≥ B / (s·(on - B) + 1)`; if that denominator is not above 0, never. So the buffed fight may stop at `B`. If it did, the plain one may too, and if both did, the blend is under `B`. If the buffed one did not stop, the plain one may stop at the value above. If only the buffed one stopped, it is priced again in full. Nothing is assumed about the fights. `B` is the bar with its margin already taken off, so the blend is short of the bar by the whole margin, however short the kills are. (With the margin on the plain score instead, `s·plain` would eat it up.)

### Single precision

The shader computes in 32-bit floats, so "no higher" becomes "higher by rounding". That is measured, not proven. In a changed shader every build was its own bar: first priced in full, then again with the rules against a bar just under its own score, by a chosen margin. 11.4 million builds of 14 searches (Plated Round on Latron Prime, Soma Prime and Hek, Arcane Awakening on Lex Prime; Bombard, Corpus Tech and an Eximus Heavy Gunner; levels 30 and 150; 1 to 10 kills, time to kill and kills per minute, rivens, elements, random pools):

| Margin | Builds lost |
|---|---|
| 1e-4 (the code's) | 0 |
| 1e-6 | 4, all with Arcane Awakening |
| none | 62 in the first ten searches (5.3 million builds), so the test does see rounding |

One case is not covered by a margin: a damage type whose size lies exactly halfway between two steps of 1/32. Rounding can send it up in one pass and down in another, and the score moves by more than 1e-4. The full calculation settles such a tie by the same luck. No build of the audit was lost to it. Whoever wants it gone rounds the types before they are multiplied by the bucket.
