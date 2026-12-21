# Portau genetic algorithm (one-time run, issue #315)

This tuned the Portau solver ONCE, offline. The result is hardcoded as `HEURISTIC` in
`src/web/portau-solver.js`. Nothing here runs again automatically: not in the website, not in CI.
The files stay so the run can be checked or repeated by hand.

- `portau-ga.c`: a C port of the rules (`portau-game.js`), the expectiminimax search and its leaf
  heuristic, the warframe.com House bot and the greedy player (`portau-solver.js`), plus the GA.
  The JS solver stops on time, this port on a node budget (JS manages about 650k nodes a second,
  so 200 ms a move is about 130k nodes), which makes a run deterministic.
- `dump.ts`: plays seeded matches in JS and writes each position with the JS solver's value of every
  action, for the fidelity check.

## Build and check

```sh
gcc -O2 -march=native -std=gnu17 -Wall -Wextra -fopenmp -o tools/portau-ga/portau-ga tools/portau-ga/portau-ga.c -lm
node tools/portau-ga/dump.ts --games 6 --depth 2 | tools/portau-ga/portau-ga verify
```

`verify` recomputes every dumped position at the same depth and fails if any action's value differs
from the JS solver's by more than 1e-9. On 2026-12-15 it agreed on 82 positions to 1.4e-15.

## The run (2026-12-15)

Players: `base` is the solver with the hand-set weights from #309 (`0.6, 0.3, 1.5, 0.5, 1, 1.3`),
`web` the House bot, `w:now,threat,joker,trade,base,spread` the solver with other weights,
`rule:...` the fixed rule. Every result is the share of matches won (a tie counts half), each deal
played from both seats.

```sh
portau-ga evolve --what weights --against base --pop 20 --gens 25 --deals 300 --nodes 20000 --seed 315
portau-ga evolve --what rule    --against base --pop 20 --gens 25 --deals 300 --nodes 20000 --seed 316
```

Each generation meets 300 fresh deals (600 matches a candidate); the last population's top 4 are then
re-scored on 3,000 new deals.

| Candidate | Against `base` |
|---|---|
| Fixed rule, no search (best of 4) | 0.459 (6,000 matches) |
| Leaf weights (best of 4: `0.893, 0.590, 2.659, 1.823, 2.581, 1.015`) | 0.506 (6,000 matches) |

Independent check of that weight set, on seeds the GA never saw:

```sh
portau-ga match --a w:0.893,0.590,2.659,1.823,2.581,1.015 --b base --deals 10000 --nodes 20000  --seed 9001  # 0.5178
portau-ga match --a w:0.893,0.590,2.659,1.823,2.581,1.015 --b base --deals 1500  --nodes 130000 --seed 9003  # 0.5170
portau-ga match --a w:0.893,0.590,2.659,1.823,2.581,1.015 --b web  --deals 3000  --nodes 20000  --seed 9002  # 0.7472
portau-ga match --a base                                   --b web  --deals 3000  --nodes 20000  --seed 9002  # 0.7442
```

In JS, with the weights hardcoded (`tools/portau-bench.ts`, 200 ms a move, 100 matches each): 80 won,
1 tied, 19 lost against the House bot; 52 won, 2 tied, 46 lost against the old weights
(`--opponent solver:0.6,0.3,1.5,0.5,1,1.3`). Too few matches to prove anything alone, but the same
direction as the C result.

About 1.8 points better head to head (20,000 matches, about 5 standard errors), at both node
budgets; about the same against the House bot. The weights won and were hardcoded; the fixed rule
lost to the search clearly and was dropped.

What changed: a Joker in hand is worth more (2.7 points instead of 1.5), usable trades count more
(1.8 instead of 0.5), and the estimate is less sure of a lead, most of all near the end (its spread
is 3.6 points instead of 2.3 with one slot left, 6.1 instead of 5.5 with twelve).
