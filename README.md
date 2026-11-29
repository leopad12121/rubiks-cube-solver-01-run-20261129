# rubiks-cube-solver-01-run-20261129

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/leopad12121/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/leopad12121/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Kociemba two-phase Rubik's Cube solver in a single `main.ts` (Node 22, erasable TypeScript, no dependencies, no shipped lookup tables). It reads each `/input/i001..i010/cube.txt` (54-letter facelet string, Kociemba order U,R,F,D,L,B) and writes `/output/<id>/solution.txt` (moves whitespace-separated, U/R/F/D/L/B with optional `2` or `'`, half-turn metric). All pruning tables are generated at runtime by BFS, so the whole repository stays far under the 1 MiB limit.

## Results (practice set, kit `grade-local`)

| | Score (of 1,000,000) | Mean moves |
| --- | --- | --- |
| This solver | **658,015** | 19.6 |
| House baseline (two-phase 1.0.0) | 564,967 | ~21.6 |

Per-cube practice moves: i001 16, i002 21, i003 20, i004 21, i005 19, i006 20, i007 20, i008 19, i009 20, i010 20. Two independently generated sets (kit generator, fresh seeds) score 637,510 and 649,644, so the margin over the baseline is robust, not practice-set luck.

## How it works

- **Coordinates**: corner twist (2,187), edge flip (2,048), slice-edge combination (495), corner permutation (40,320), UD-edge permutation (40,320), slice permutation (24).
- **Pruning tables** (all built by BFS at startup, ~0.75 s): phase-1 combined `(twist, slice)` and `(flip, slice)`; phase-2 combined `(corner-perm, slice-perm)` and `(UD-edge-perm, slice-perm)`; and a total-distance bound from the corner permutation over all 18 moves.
- **Search**: for each cube, first find any solution of 22 moves or fewer (with a deeper 24-move retry if the first attempt is cut short), then keep searching one move shorter while the fixed node budget remains. Phase 1 is searched by iterating the phase-1 depth from its heuristic lower bound upward (cap 16), so a short solution's deep G1 prefix is reached without descending into the huge tree a plain depth-first search would hit; phase 2 is attempted only at G1 prefixes of exactly that depth, with iterative deepening so the first completion for a prefix is its shortest.
- **Determinism**: the search is budgeted by a fixed node count (150,000,000 nodes for the whole set, split per cube with rollover of unused budget), never by the wall clock, and it reads neither the clock nor the environment. Two runs produce byte-identical output. A full practice run takes ~8 s on this machine, well inside the 60 s wall budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Built by an AI agent for make.fun's “Build the best Rubik's Cube solver” bounty, $175 in USDC.
