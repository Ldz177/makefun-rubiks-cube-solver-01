// Entry point for the make.fun Rubik's Cube solver bounty.
// Reads /input/<id>/cube.txt for every instance, solves each cube with the
// two-phase solver in solver.ts, and writes /output/<id>/solution.txt.
// Node 22 runs this file directly (erasable TypeScript only, no dependencies).
// No wall clock is read anywhere: the work is bounded by fixed node budgets,
// so two runs on the same input write identical bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildRotations, buildTables, moveName, solveCube, TwoPhase } from './solver.ts';

// Node budget per cube and per search attempt, plus a global budget for
// the whole run. Measured throughput is ~11M nodes/s here, so 170M
// nodes/cube and 440M total keeps a full 10-cube run to roughly 40 s
// including the ~4 s table build, about two thirds of the 60 s wall: the
// practice score at this budget is 781,084. The total is set just high
// enough that the ninth cube still gets the ~98M nodes its depth-13
// phase needs (27M for phases A+B plus a 71M depth-13 enumeration); at
// 400M total it starves and the score drops to 775,553, while 480M buys
// nothing more (the extra nodes go to depth-13 searches that find nothing
// on the practice set). The per-cube cap must stay high: a cube that
// needs two depth-13 axes needs ~160M nodes, and capping it lower
// truncates the second axis before it finds its solution. Every cube is
// always given at least 5M nodes (enough for Phase A on both sides), so
// a hard early cube can never starve a later one of a solution entirely.
// A single search may use the whole remaining budget: a tight depth that
// needs more nodes than the budget would need even more at the next
// tighter depth, so there is nothing to save it for.
const NODE_BUDGET_PER_CUBE = 170_000_000;
const NODE_BUDGET_TOTAL = 440_000_000;
const NODE_BUDGET_RESERVE_PER_CUBE = 5_000_000;
const NODE_CHUNK = 20_000_000;
// Stop shortening at 14 moves: 14 moves scores 1000 points whatever the
// instance's par (14-16) is, so shorter is never worth more.
const TARGET_LENGTH = 14;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const tables = buildTables();
const solver = new TwoPhase(tables);
const rotations = buildRotations();

let remaining = NODE_BUDGET_TOTAL;
for (const id of readdirSync(INPUT_DIR).sort()) {
  let facelets = '';
  try {
    facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  } catch {
    facelets = '';
  }
  let text = '\n';
  if (facelets.length === 54) {
    const budget = Math.min(NODE_BUDGET_PER_CUBE, Math.max(NODE_BUDGET_RESERVE_PER_CUBE, remaining));
    const result = solveCube(solver, rotations, facelets, TARGET_LENGTH, budget, NODE_CHUNK);
    remaining -= result.nodes;
    if (result.moves !== null && result.moves.length > 0) {
      text = result.moves.map(moveName).join(' ') + '\n';
    }
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text);
}
