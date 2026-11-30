[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Ldz177/makefun-rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Ldz177/makefun-rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver — make.fun bounty entry

Build the best Rubik's Cube solver, 29 November 2026.
Bounty: https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

## Result

| | |
|---|---|
| Practice-set score (official kit scorer, `grade-local`) | **781,084** / 1,000,000 |
| House baseline (practice) | 564,967 |
| Instances answered | 10 / 10 (all valid, 15–20 moves) |
| Runtime on the practice set | ~40 s (limit 60 s, 1 CPU; the grade flags `wall_budget_over_half`) |
| Peak memory | ~324 MB (limit 512 MB) |
| Determinism | two runs write byte-identical outputs (verified by `grade-local`, L1 regrade reproduced byte for byte) |
| Submission size | 55,909 bytes (limit 1 MiB) |

Per-instance practice points: i001 812,500 (16 moves), i002 822,837 (17),
i003 812,500 (16), i004 896,889 (15), i005 908,651 (17), i006 634,349 (19),
i007 634,349 (19), i008 698,615 (19), i009 767,313 (19), i010 822,837 (17).
Mean length 17.4 moves.

The score beats the official baseline by ~216,000 points and clears the
rough ~750,000 estimate for the paid places. On ten fresh random 16–18-move
scrambles it averages 740.9 points per cube (~740,900 on a 10-cube set),
10/10 solved, mean length 18.70 moves — a harder sample than the practice
set (two cubes stayed at 20 even with a 170M-node budget each), so the
entry should be competitive for the top 50 paid places on the unseen scored
set (estimated cutoff ~750,000), though that is not guaranteed.

## Algorithm

A from-scratch Kociemba two-phase solver, written in erasable TypeScript
(`solver.ts`, no dependencies, Node 22 type-stripping).

**Model.** Cubie representation (corner/edge permutation + orientation),
converted to coordinates: twist (2187), flip (2048), slice (495),
corner permutation (40320), UD-edge permutation (40320), E-edge
permutation (24). All move tables and pruning tables are generated at run
time by BFS — nothing is copied from another solver.

**Phase 1.** IDA* over all 18 moves to reach the subgroup G1
(twist = flip = slice = 0), guided by the max of three two-coordinate
pruning tables (twist×flip, slice×twist, slice×flip).

**Phase 2.** IDA* over U/D quarter turns and R/L/F/B half turns to solve,
guided by the max of nine lower bounds: corner permutation, UD-edge
permutation, E-edge permutation, (corner perm, E-edge perm),
(UD-edge perm, E-edge perm), and four corner+edge subset pattern
databases (see below). All are exact BFS distances in their relaxed
problem, hence admissible lower bounds.

**Phase-2 subset pattern databases (the optimization that mattered).**
Four base coordinates track the positions of 4 corner pieces and 4
UD-edge pieces among 8 positions each (partial-permutation rank,
P(8,4) = 1680 values): U corners, D corners, U edges, D edges. Pairing
a corner coordinate with an edge coordinate gives a 2,822,400-state
pattern database whose BFS distance is the exact distance to solve
those 4 corners and 4 edges together. The four pairings (U,U), (D,D),
(U,D), (D,U) capture the corner-vs-UD-edge interaction the
single-coordinate tables miss: on the practice set they raise the mean
phase-2 lower bound on the best G1 states from ~6.5–7 to ~9.9, close to
the true phase-2 distances of 11–13. The coordinates are carried
incrementally through the phase-2 search (four move tables, four array
lookups per node), so the stronger bound costs almost nothing at search
time. Table build takes ~4 s total.

Two bugs in these databases were found and fixed in this session
(2026-11-30), both by direct measurement, not by inspection alone:

1. `enumerateG1` built each G1 state's subset coordinates from
   `coordsOf()`, which does not return them — so `cU/eU/cD/eD` were
   `undefined`, the PDB lookups returned `undefined`, and the databases
   were silently switched off in the whole driver path (they only ever
   worked in the fallback plain search, which uses `g1Coords()`).
   Fixed by calling `subsetCoordsOf()` in `enumerateG1`.
2. The pair BFS started every pairing at `(0,0)` — but the D pieces'
   solved positions `[4,5,6,7]` rank 984, not 0, so three of the four
   PDBs measured distance to a state where the D pieces sit in the U
   positions, and overestimated wildly (h2 = 11 on the solved cube).
   Fixed by starting each pair BFS at its own solved coordinate
   (`(0,0)`, `(984,984)`, `(0,984)`, `(984,0)`). Validated: 0
   overestimates in 500 random phase-2 states, solved h2 = 0.

With both fixes the databases genuinely tighten h2, which changes the
driver's behaviour: Phase B's side-skip (see below) had been calibrated
for the weak, PDB-less h2 and skipped too much once h2 became correct,
so the skip now compares strictly (`minLb > best`, not `>=`).

**Driver (the part that matters).** A plain depth-first two-phase search
tries G1 states in move order and burns its budget on states whose
phase-2 distance is far above the bound. Instead, this solver:

1. enumerates the G1 states reachable within a bounded phase-1 depth,
   deduped by their phase-2 coordinates, keeping the shortest prefix
   for each;
2. sorts them by the lower bound on the total solution length
   (prefix length + phase-2 lower bound);
3. tries phase 2 on them best-first, always asking for one move
   shorter than the best solution so far, and stops when the next
   state's lower bound cannot improve on the best.

A phase-2 fail memo (keyed by the phase-2 coordinates, which form a
self-contained subproblem) is kept across searches and cubes, so a
failed phase-2 state is never re-proved; it is capped at 1M entries to
keep peak memory under the 512 MB limit.

**Three UD axes.** Only which axis is U/D matters for the two-phase
split, not the rotation around it, so the 24 whole-cube rotations
collapse to 3 distinct decompositions. The driver solves from all three.

**The inverse cube.** If T solves the inverse cube, T⁻¹ solves the
original with the same length — but the two-phase optimum of the inverse
can differ by 1–2 moves, so the driver solves both sides and keeps the
shorter. On the practice set the inverse side wins four cubes outright
(i002 19 → 17, i006/i007 20 → 19, i010 19 → 17).

The driver runs in three phases, sharing one node budget:

- Phase A: phase-1 depth 11 on all 3 axes, on the cube and on its
  inverse (~1M nodes each). This alone scores 715,552 on the practice
  set in ~3.5 s of solving.
- Phase B: for cubes still at 18 moves or longer, phase-1 depth 12
  (full enumeration, ~5–13M nodes per axis), most promising side first
  (lowest depth-11 lower bound), best two axes per side, stopping at
  the first axis that improves the best. Depth 12 finds 16–19 move
  solutions a different axis missed at depth 11 (practice: i003
  20 → 16, i002 19 → 17, i007 20 → 19). Cubes already at 17 or shorter
  skip Phase B: on the practice set it never improved one, and the
  nodes are worth more elsewhere. The winning axis is not predictable
  from the depth-11 lower bounds (ties everywhere) — one axis per side
  loses i003's 16, which is why two are tried. Phase B skips a side
  only when its minimum lower bound is strictly above the best
  (`minLb > best`): the `>=` version lost i003's 16 once the subset
  PDBs were fixed and h2 became correct, because depth 11's lower
  bound can now sit exactly on the best while depth 12 still improves
  it.
- Phase C: for cubes still at 20 moves, phase-1 depth 13, axes in
  index order (original orientation first), stopping when the best
  reaches 18. Depth 13 costs ~5x depth 12 per axis, but its state set
  contains prefix-13 G1 states depth 12 never sees, and those can be
  dramatically better: on the practice set i004 goes 20 → 15 on the
  second axis (a 13-move prefix plus a 2-move phase 2), verified
  against the kit's Cube.

**Determinism and budgets.** No wall clock is read anywhere. All work is
bounded by fixed node budgets (170M nodes per cube, 440M total for the
run, every cube always given at least 5M nodes so a hard early cube can
never starve a later one of a solution), so two runs on the same input
write identical bytes. The total budget is set so the run lands at
~40 s, about two thirds of the 60 s wall. 440M is the smallest total
that scores 781,084 on the practice set: at 400M the ninth cube gets
only ~78M nodes, short of the ~98M its depth-13 axis needs (27M for
phases A+B plus a 71M depth-13 enumeration), so it stays at 20 and the
score drops to 775,553. 480M buys nothing more (the extra nodes go to
depth-13 searches that find nothing on the practice set) and only adds
wall time. The per-cube cap must stay high — a cube that needs two
depth-13 axes needs ~160M nodes, and capping it at 120M truncates the
second axis before it finds its solution (measured: i004 drops back
to 20). If the grading server runs slower than this machine, 440M
leaves roughly a 25% slowdown margin; a 30% slowdown would time out,
which is the main risk of this entry.

## Files

- `repo/main.ts` — entry point. Reads `/input/<id>/cube.txt`, writes
  `/output/<id>/solution.txt` (UTF-8, ≤ 1,024 bytes, moves
  space-separated, half-turn metric). Unsolved instances write an empty
  line (valid format, 0 points).
- `repo/solver.ts` — the solver (model, tables, search, driver).
- `repo/LICENSE` — MIT, copyright 2026 Li Dazhao.
- `dev/test-model.mjs` — model tests against the kit's Cube.
- `dev/test-solve.mjs` — solving tests on random 16–18-move scrambles.

## How to run

```sh
# On the practice set (from this directory):
MAKEFUN_INPUT_DIR=dev/kit/rubiks-cube-solver-01-run-20261129-kit/practice/input \
MAKEFUN_OUTPUT_DIR=/tmp/mf-out node repo/main.ts

# Grade it the way the server does:
node dev/kit/rubiks-cube-solver-01-run-20261129-kit/cli/makefun.mjs grade-local \
  --kit dev/kit/rubiks-cube-solver-01-run-20261129-kit --bot repo \
  --driver process --worktree
```

Node budgets: 170M nodes per cube, 440M total. Measured throughput
~11–13M nodes/s on this machine, so a 10-cube run is ~40 s including
the ~4 s table build — about two thirds of the 60 s limit.

## Tests

- `node dev/test-model.mjs` — **ALL MODEL TESTS PASSED**: 300 random
  scrambles match the kit's Cube facelet-for-facelet; inverse scrambles
  solve; all coordinate encode/decode round-trips; move tables match
  direct cubie application; pruning tables are sane (maxima twist 6,
  flip 7, slice 5, twistFlip 9); the phase-1 heuristic never exceeds the
  scramble length; 24 distinct rotations; 0/200 rotation failures.
- Practice set, official scorer (`grade-local`) — **781,084**, 10/10
  answered, all solutions valid (15–19 moves), byte-identical outputs
  on the L1 regrade; runtime ~40 s, size 55,909 bytes.
- Ten fresh random 16–18-move scrambles (170M nodes per cube, no shared
  total cap) — mean 740.9 points per cube (~740,900 on a 10-cube set),
  10/10 solved, mean length 18.70 moves, every solution verified
  against the kit's Cube. Two cubes stayed at 20 even with a 170M-node
  budget each.

## Honest assessment

The solver beats the house baseline (564,967) on the practice set by
~216,000 points, so it qualifies for a prize **if** it also lands in the
top 50 paid places on the final (unseen) set. The practice score of
781,084 clears the rough ~750,000 estimate for the paid places, but
fresh random cubes score lower (~740,900 on a 10-cube sample), so the
entry is plausibly in range — not guaranteed. The main risk is the
~40 s runtime: if the grading server is ~30% slower than this machine
the run could time out and score 0.

What was tried and what it did (all measured with the official kit
scorer on the practice set):

- Baseline two-phase, identity orientation, depth-12 enumeration,
  6M-node cap: **630,433** (mean 20.1 moves).
- Full (untruncated) depth-12 enumeration: **662,198** (mean 19.5).
  The 6M cap had been truncating the G1 set on most cubes.
- Four subset pattern databases in h2: no score change on their own
  (662,198) — they rank states better but the enumerated set was the
  same; their value is that phase 2 became cheap enough to afford more
  G1 states.
- Three UD axes at depth 12: **711,750** (mean 18.6). The axes are the
  single biggest early win (+49,500 over the single-axis version).
- Depth-11 axes + depth-12 only for cubes at 20+: same 711,750 in
  ~18 s instead of ~29 s.
- Solving the inverse cube as well (both sides, depth 11 + depth 12):
  **745,064** (mean 18.1). The inverse side wins four cubes outright.
- Depth-13 phase for cubes still at 20: **775,553** (mean 17.5) at a
  320M-node total budget. The depth-13 gain is concentrated in one
  cube (i004 20 → 15, a 13-move prefix plus a 2-move phase 2); the
  other 20-move cube stays at 20 because the budget runs out before
  its depth-13 axis.
- **This session (2026-11-30): two pattern-database bugs fixed.**
  The subset PDBs had never actually been active in the driver path
  (undefined coordinates in `enumerateG1`) and three of the four were
  measuring distance to the wrong target (D pieces rank 984, not 0),
  wildly overestimating. Fixing both, plus changing Phase B's side
  skip from `>=` to `>` (the correct h2 needs the strict comparison),
  then raising the total budget 320M → 440M so the ninth cube gets
  the ~98M nodes its depth-13 axis needs: **781,084** (mean 17.4),
  i009 20 → 19. 480M scores the same 781,084 in ~44 s; 400M drops
  back to 775,553 (i009 starves).
- **Dead ends, all measured this session:** stronger total-length
  pruning bounds (corner-subset 18, slice+corner-perm pair, edgeU18,
  corner-subset×twist pair) each cut nodes by only ~0.0–1.0%
  (max bound 6–9 vs the 18 needed) — bounds collapse deep in the
  phase-1 tree. Depth-13 on the original side finds no 18 for i006,
  i008, i009 on any axis (two-phase optimum at depth ≤12 is already
  19). Extending Phase C to cubes at 19 **loses** points (775,553 at
  480M): i006 burns 170M on fruitless axes and starves i007/i008/i009.
  Depth-13 on the inverse side does find i006 → 16, i007 → 16,
  i008 → 18 — but each winning axis costs ~110–160M nodes, there is
  no reliable signal for which axis to try (depth-11/12 lower bounds
  do not identify winners), and the hits are lottery tickets (~25%
  per axis). Buying all three would need ~640M+ nodes, over the wall.

Why 19-move cubes remain: for these 16–18-move scrambles the optimal
solution is 16–18 moves, but the two-phase optimum for some cubes is
~20 — the global optimum is generally not a two-phase solution, and
the phase-2 lower bound (even with the subset PDBs, ~9.9 vs true
11–13) still underestimates by 2–3 moves, so the search cannot tell a
20-move two-phase solution from a shorter one it has not enumerated.
Depth 13 helps where the shorter solution's phase-1 prefix is 13 moves,
but each depth-13 axis costs ~70–140M nodes, so only the worst cubes
get it. **800,000 on the practice set is not reachable in 60 s with
this approach**: it would need i007 → 16, i009 → 19, and one of
i006/i008 → 18, about 640M+ nodes of depth-13 searching (~700M
total). Getting there would need a fundamentally different solver
(e.g. an optimal IDA* solver with a large pattern database, or a
three-phase search), which does not fit in the 60 s / 1 CPU / 512 MB
budget in plain Node. The realistic ceiling of this solver is
~781,000 on the practice set.

## What is still needed to submit

Nothing in this repo has been submitted and no make.fun account exists.
Submission is a separate step for the parent agent:

1. Create a public GitHub repo containing `repo/` (`main.ts`,
   `solver.ts`, `LICENSE`) — the entry point must be `main.ts` at the
   repo root.
2. Create a make.fun account with a Solana wallet.
3. Submit via the kit CLI (`node cli/makefun.mjs`) before the deadline
   **2026-12-02 20:00 Beijing time (12:00 UTC)**.
4. The competition's `thinking_own_work` check requires the transcript
   bundle of the sessions that built the entry; the parent agent must
   supply those. No code was fetched from elsewhere — the solver was
   written from scratch in this workspace.
