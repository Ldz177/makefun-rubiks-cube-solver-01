// Rubik's Cube solver — Kociemba two-phase, written from scratch for the
// make.fun bounty "Build the best Rubik's Cube solver, 29 November 2026".
//
// Approach: cubie model (corners cp/co, edges ep/eo) with Kociemba coordinates
// (twist 2187, flip 2048, slice 495; corner-perm 40320, UD-edge-perm 40320,
// E-edge-perm 24). Move tables and pruning tables are generated at run time by
// breadth-first search from the solved state, so the repository ships no lookup
// data. The search is a deterministic two-phase IDA*: phase 1 reaches the
// subgroup G1 (all pieces oriented, E-slice edges in the E slice), phase 2
// finishes with U/D quarter turns and half turns on the other faces. The cube
// is tried under all 24 whole-cube orientations and the shortest solution wins.
// Node budgets (never the wall clock) bound the work, so two runs on the same
// input write identical bytes.
//
// Input/output contract (kit): /input/<id>/cube.txt holds a 54-letter facelet
// string, Kociemba order, faces U R F D L B. A solution is a move string,
// moves separated by white space, U/U2/U' each counting one move (half-turn
// metric). Scrambles are 16-18 moves, so par is 14-16 and the optimal solution
// is at most 18 moves.

// ---------------------------------------------------------------------------
// Faces and moves. Face numbers U=0 R=1 F=2 D=3 L=4 B=5. A move number is
// face*3 + power, power 0 = clockwise quarter, 1 = half, 2 = counter-clockwise.
// ---------------------------------------------------------------------------
export const FACES = 'URFDLB';
const FACE_OF = (m: number): number => (m / 3) | 0;
const OPPOSITE = [3, 4, 5, 0, 1, 2]; // U<->D, R<->L, F<->B

// The six quarter turns as cubie transforms. A transform T acts on a state S as
//   cp'[to] = cp[T.cp[to]], co'[to] = (co[T.cp[to]] + T.co[to]) % 3
//   ep'[to] = ep[T.ep[to]], eo'[to] = (eo[T.ep[to]] + T.eo[to]) % 2
// Corners are URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF
// DL DB FR FL BL BR (0..11). This is the standard definition of the six face
// turns, fixed by the cube's geometry.
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

interface Transform { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

const BASIC: Transform[] = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose transforms: apply a, then b.
function compose(a: Transform, b: Transform): Transform {
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face*3 + power, applied (power+1) times.
export const MOVES: Transform[] = (() => {
  const out: Transform[] = [];
  for (let f = 0; f < 6; f++) {
    let t = BASIC[f];
    out.push(t);
    t = compose(t, BASIC[f]);
    out.push(t);
    t = compose(t, BASIC[f]);
    out.push(t);
  }
  return out;
})();

export function moveName(m: number): string {
  return FACES[FACE_OF(m)] + ['', '2', "'"][m % 3];
}

// ---------------------------------------------------------------------------
// Cubie state and facelet conversion.
// Facelet string: 54 letters, faces U R F D L B, nine facelets each, row by
// row as the face is seen from outside with U up; F at the bottom of U's
// picture and at the top of D's. Solved: U*9 R*9 F*9 D*9 L*9 B*9.
// ---------------------------------------------------------------------------
export interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

export function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

export function applyMoveTo(c: Cubie, m: number): void {
  const t = MOVES[m];
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) { cp[to] = c.cp[t.cp[to]]; co[to] = (c.co[t.cp[to]] + t.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = c.ep[t.ep[to]]; eo[to] = (c.eo[t.ep[to]] + t.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

// The cube a facelet string names, or null when it names no reachable cube.
export function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// Parse a move string ("U R2 F'") into move numbers, or null on a bad token.
export function parseMoves(text: string): number[] | null {
  const out: number[] = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Kociemba coordinates.
//   twist: corner orientations, 3^7 = 2187 (the 8th follows from the twist sum)
//   flip:  edge orientations, 2^11 = 2048 (the 12th follows from the flip sum)
//   slice: which 4 of the 12 edge slots hold E-slice edges, C(12,4) = 495
//   cp:    corner permutation rank, 8! = 40320
//   epUD:  permutation rank of the 8 U/D edges, 8! = 40320
//   epE:   permutation rank of the 4 E-slice edges, 4! = 24
// Phase 1 drives (twist, flip, slice) to zero; phase 2 drives (cp, epUD, epE)
// to zero with U/D quarter turns and half turns on the other faces.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = (() => {
  const b: number[][] = [];
  for (let n = 0; n <= 12; n++) {
    b[n] = [];
    for (let k = 0; k <= 12; k++) b[n][k] = k > n ? 0 : k === 0 || k === n ? 1 : b[n - 1][k - 1] + b[n - 1][k];
  }
  return b;
})();

function permRank(p: number[]): number {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    r += smaller * FACT[n - 1 - i];
  }
  return r;
}

function permUnrank(rank: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (r / f) | 0;
    r -= idx * f;
    out[i] = avail.splice(idx, 1)[0];
  }
}

export function encodeTwist(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}

export function decodeTwist(t: number, co: number[]): void {
  let s = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}

export function encodeFlip(eo: number[]): number {
  let t = 0;
  for (let i = 10; i >= 0; i--) t = t * 2 + eo[i];
  return t;
}

export function decodeFlip(t: number, eo: number[]): void {
  let s = 0;
  for (let i = 0; i < 11; i++) { eo[i] = t % 2; s += eo[i]; t = (t / 2) | 0; }
  eo[11] = s % 2;
}

// Rank of the sorted positions p0<p1<p2<p3 of the E-slice edges (combinatorial
// number system: rank = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4)), counted down from
// the solved positions (8,9,10,11) so the solved cube has slice 0.
export function encodeSlice(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4]);
}

export function decodeSlice(s: number, ep: number[]): void {
  // E edges go to the ranked positions; U/D edges fill the rest in order.
  const pos: number[] = [];
  let rem = 494 - s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (BINOM[p + 1][k + 1] <= rem) p++;
    pos[k] = p;
    rem -= BINOM[p][k + 1];
  }
  const isE = new Array<boolean>(12).fill(false);
  for (const p of pos) isE[p] = true;
  let ud = 0, e = 8;
  for (let i = 0; i < 12; i++) ep[i] = isE[i] ? e++ : ud++;
}

export function encodeCP(cp: number[]): number { return permRank(cp); }
export function decodeCP(r: number, cp: number[]): void { permUnrank(r, 8, cp); }

export function encodeEpUD(ep: number[]): number {
  // Rank of the 8 U/D edges (values 0..7) over positions 0..7.
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permRank(p);
}

export function decodeEpUD(r: number, ep: number[]): void {
  permUnrank(r, 8, ep);
  ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
}

export function encodeEpE(ep: number[]): number {
  const p: number[] = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permRank(p);
}

export function decodeEpE(r: number, ep: number[]): void {
  const p = [0, 0, 0, 0];
  permUnrank(r, 4, p);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) ep[8 + i] = p[i] + 8;
}

// A cube's six coordinates.
export interface Coords { tw: number; fl: number; sl: number; cp: number; eud: number; ee: number; }

export function coordsOf(c: Cubie): Coords {
  return {
    tw: encodeTwist(c.co), fl: encodeFlip(c.eo), sl: encodeSlice(c.ep),
    cp: encodeCP(c.cp), eud: encodeEpUD(c.ep), ee: encodeEpE(c.ep),
  };
}

// ---------------------------------------------------------------------------
// Move tables. Built once at start-up by applying each move to a decoded
// coordinate state: a coordinate's evolution depends only on that coordinate
// and the move, so a representative state (other coordinates at identity)
// gives the whole table.
// ---------------------------------------------------------------------------
export interface Tables {
  twistMove: Int16Array; flipMove: Int16Array; sliceMove: Int16Array;
  cpMove: Int32Array; epUDMove: Int32Array; epEMove: Int16Array;
  twistPrun: Int8Array; flipPrun: Int8Array; slicePrun: Int8Array;
  cpPrun: Int8Array; epUDPrun: Int8Array; epEPrun: Int8Array;
  twistFlipPrun: Int8Array; sliceTwistPrun: Int8Array; sliceFlipPrun: Int8Array;
  // Phase-2 2D pruning tables: (corner perm, E-edge perm) and
  // (UD-edge perm, E-edge perm). Each is an exact BFS distance in the
  // relaxed problem, hence an admissible lower bound on phase-2 distance.
  cpEPrun: Int8Array; epUDEPrun: Int8Array;
  // Phase-2 subset move tables (stride 10 over PHASE2_MOVES) and pattern
  // databases (corner+edge subsets, 1680 x 1680 each).
  cUMove: Int16Array; eUMove: Int16Array; cDMove: Int16Array; eDMove: Int16Array;
  pdbUU: Int8Array; pdbDD: Int8Array; pdbUD: Int8Array; pdbDU: Int8Array;
}

function buildMoveTables(): Pick<Tables, 'twistMove' | 'flipMove' | 'sliceMove' | 'cpMove' | 'epUDMove' | 'epEMove'> {
  const twistMove = new Int16Array(2187 * 18);
  const flipMove = new Int16Array(2048 * 18);
  const sliceMove = new Int16Array(495 * 18);
  const cpMove = new Int32Array(40320 * 18);
  const epUDMove = new Int32Array(40320 * 18);
  const epEMove = new Int16Array(24 * 18);
  const c = solvedCubie();
  for (let tw = 0; tw < 2187; tw++) {
    decodeTwist(tw, c.co);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      twistMove[tw * 18 + m] = encodeTwist(d.co);
    }
  }
  for (let fl = 0; fl < 2048; fl++) {
    decodeFlip(fl, c.eo);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      flipMove[fl * 18 + m] = encodeFlip(d.eo);
    }
  }
  for (let sl = 0; sl < 495; sl++) {
    decodeSlice(sl, c.ep);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      sliceMove[sl * 18 + m] = encodeSlice(d.ep);
    }
  }
  for (let r = 0; r < 40320; r++) {
    decodeCP(r, c.cp);
    c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      cpMove[r * 18 + m] = encodeCP(d.cp);
    }
  }
  for (let r = 0; r < 40320; r++) {
    decodeEpUD(r, c.ep);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      epUDMove[r * 18 + m] = encodeEpUD(d.ep);
    }
  }
  for (let r = 0; r < 24; r++) {
    decodeEpE(r, c.ep);
    c.cp = [0, 1, 2, 3, 4, 5, 6, 7]; c.co = [0, 0, 0, 0, 0, 0, 0, 0]; c.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let m = 0; m < 18; m++) {
      const d = solvedCubie();
      d.co = c.co.slice(); d.cp = c.cp.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMoveTo(d, m);
      epEMove[r * 18 + m] = encodeEpE(d.ep);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epUDMove, epEMove };
}

// Breadth-first distances from 0 over a move table with `n` states and the
// given move list (move indices into the table's stride).
function bfsPrun(n: number, stride: number, table: Int16Array | Int32Array, moves: number[]): Int8Array {
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = table[s * stride + m];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

// BFS over a pair (a in [0,na), b in [0,nb)) with two move tables.
function bfsPair(na: number, nb: number, tableA: Int16Array | Int32Array, tableB: Int16Array | Int32Array, moves: number[]): Int8Array {
  const n = na * nb;
  const dist = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0, tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / nb) | 0, b = s % nb;
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = tableA[a * 18 + m] * nb + tableB[b * 18 + m];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
export const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

export function buildTables(): Tables {
  const mt = buildMoveTables();
  const twistPrun = bfsPrun(2187, 18, mt.twistMove, ALL18);
  const flipPrun = bfsPrun(2048, 18, mt.flipMove, ALL18);
  const slicePrun = bfsPrun(495, 18, mt.sliceMove, ALL18);
  const cpPrun = bfsPrun(40320, 18, mt.cpMove, PHASE2_MOVES);
  const epUDPrun = bfsPrun(40320, 18, mt.epUDMove, PHASE2_MOVES);
  const epEPrun = bfsPrun(24, 18, mt.epEMove, PHASE2_MOVES);
  const twistFlipPrun = bfsPair(2187, 2048, mt.twistMove, mt.flipMove, ALL18);
  const sliceTwistPrun = bfsPair(495, 2187, mt.sliceMove, mt.twistMove, ALL18);
  const sliceFlipPrun = bfsPair(495, 2048, mt.sliceMove, mt.flipMove, ALL18);
  const cpEPrun = bfsPair(40320, 24, mt.cpMove, mt.epEMove, PHASE2_MOVES);
  const epUDEPrun = bfsPair(40320, 24, mt.epUDMove, mt.epEMove, PHASE2_MOVES);
  const sub = buildSubsetTables();
  return { ...mt, twistPrun, flipPrun, slicePrun, cpPrun, epUDPrun, epEPrun,
           twistFlipPrun, sliceTwistPrun, sliceFlipPrun, cpEPrun, epUDEPrun,
           ...sub };
}

// Build the phase-2 subset move tables and the four pair pattern databases.
function buildSubsetTables(): Pick<Tables, 'cUMove' | 'eUMove' | 'cDMove' | 'eDMove' | 'pdbUU' | 'pdbDD' | 'pdbUD' | 'pdbDU'> {
  // Position permutation of corner pieces and of UD-edge pieces under each
  // phase-2 move: posPerm[oldPosition] = newPosition.
  const cornerPosPerm: number[][] = [];
  const edgePosPerm: number[][] = [];
  for (const m of PHASE2_MOVES) {
    const t = MOVES[m];
    const pc = new Array<number>(8), pe = new Array<number>(8);
    for (let to = 0; to < 8; to++) { pc[t.cp[to]] = to; pe[t.ep[to]] = to; }
    cornerPosPerm.push(pc);
    edgePosPerm.push(pe);
  }
  const buildMove = (posPerm: number[][]): Int16Array => {
    const tab = new Int16Array(SUB_N * 10);
    const pos = [0, 0, 0, 0];
    for (let r = 0; r < SUB_N; r++) {
      subsetUnrank(r, pos);
      for (let k = 0; k < 10; k++) {
        const np = [posPerm[k][pos[0]], posPerm[k][pos[1]], posPerm[k][pos[2]], posPerm[k][pos[3]]];
        tab[r * 10 + k] = subsetRank(np);
      }
    }
    return tab;
  };
  const cUMove = buildMove(cornerPosPerm);
  const eUMove = buildMove(edgePosPerm);
  // The D-piece coordinates use the same position permutations: a D corner
  // piece moves exactly like any other corner piece, and likewise for edges.
  const cDMove = cUMove;
  const eDMove = eUMove;
  // The BFS for a pair must start at the SOLVED coordinate of that pair.
  // The U pieces' solved positions [0,1,2,3] rank 0, but the D pieces'
  // solved positions [4,5,6,7] rank 984, not 0: starting every pair at
  // (0,0) would measure distance to a state where the D pieces sit in the
  // U positions, which is not the solved cube, and the resulting "distances"
  // overestimate wildly (h2 = 11 on the solved cube). Start each pair at
  // its own solved coordinate.
  const SOLVED_D = subsetRank([4, 5, 6, 7]);
  const bfsSubsetPair = (cTab: Int16Array, eTab: Int16Array, startC: number, startE: number): Int8Array => {
    const n = SUB_N * SUB_N;
    const dist = new Int8Array(n).fill(-1);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    dist[startC * SUB_N + startE] = 0;
    queue[tail++] = startC * SUB_N + startE;
    while (head < tail) {
      const s = queue[head++];
      const cr = (s / SUB_N) | 0, er = s % SUB_N;
      const d = dist[s] + 1;
      for (let k = 0; k < 10; k++) {
        const ns = cTab[cr * 10 + k] * SUB_N + eTab[er * 10 + k];
        if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
      }
    }
    return dist;
  };
  const pdbUU = bfsSubsetPair(cUMove, eUMove, 0, 0);
  const pdbDD = bfsSubsetPair(cDMove, eDMove, SOLVED_D, SOLVED_D);
  const pdbUD = bfsSubsetPair(cUMove, eDMove, 0, SOLVED_D);
  const pdbDU = bfsSubsetPair(cDMove, eUMove, SOLVED_D, 0);
  return { cUMove, eUMove, cDMove, eDMove, pdbUU, pdbDD, pdbUD, pdbDU };
}

// A G1 state found by phase-1 enumeration: the shortest phase-1 prefix
// that reaches it, its phase-2 coordinates, and its phase-2 lower bound.
export interface G1State {
  prefix: number[];
  cp: number; eud: number; ee: number;
  // Phase-2 subset coordinates (positions of U/D corner and UD-edge pieces
  // among the 8 corner / 8 UD-edge positions), carried so h2 can use the
  // subset pattern databases without decoding permutations in the hot loop.
  cU: number; eU: number; cD: number; eD: number;
  h2: number;
}

// ---------------------------------------------------------------------------
// Phase-2 subset coordinates. A subset coordinate is the rank of the
// positions of 4 pieces among 8 positions (partial permutation rank,
// P(8,4) = 1680 values; the solved positions rank 0). Four base coordinates:
//   cU: corner pieces 0..3 (URF,UFL,ULB,UBR) among the 8 corner positions
//   cD: corner pieces 4..7 (DFR,DLF,DBL,DRB) among the 8 corner positions
//   eU: edge pieces 0..3 (UR,UF,UL,UB) among the 8 UD-edge positions
//   eD: edge pieces 4..7 (DR,DF,DL,DB) among the 8 UD-edge positions
// Pairing a corner coordinate with an edge coordinate gives a pattern
// database (2,822,400 states) whose BFS distance is the exact distance to
// solve those 4 corners and 4 edges together, ignoring everything else.
// The four pairings (U,U), (D,D), (U,D), (D,U) together capture the
// corner-vs-UD-edge interaction that the single-coordinate tables miss:
// on the practice set they raise the mean phase-2 lower bound from ~6.5-7
// to ~9.9, close to the true phase-2 distances of 11-13.
// ---------------------------------------------------------------------------
const SUB_N = 1680; // P(8,4)
const FACT_P: number[][] = (() => {
  // P(n,k) for n<=8, k<=4
  const p: number[][] = [];
  for (let n = 0; n <= 8; n++) {
    p[n] = [];
    for (let k = 0; k <= 4; k++) { let r = 1; for (let i = 0; i < k; i++) r *= (n - i); p[n][k] = r; }
  }
  return p;
})();

export function subsetRank(pos: number[]): number {
  // pos: 4 distinct positions in 0..7, ordered by piece.
  let rank = 0;
  const used = new Array<boolean>(8).fill(false);
  for (let i = 0; i < 4; i++) {
    let a = 0;
    for (let p = 0; p < pos[i]; p++) if (!used[p]) a++;
    rank += a * FACT_P[7 - i][3 - i];
    used[pos[i]] = true;
  }
  return rank;
}

export function subsetUnrank(rank: number, out: number[]): void {
  const used = new Array<boolean>(8).fill(false);
  let r = rank;
  for (let i = 0; i < 4; i++) {
    const f = FACT_P[7 - i][3 - i];
    const a = (r / f) | 0;
    r -= a * f;
    let cnt = -1;
    for (let p = 0; p < 8; p++) {
      if (!used[p]) { cnt++; if (cnt === a) { out[i] = p; used[p] = true; break; } }
    }
  }
}

export interface SubsetCoords { cU: number; eU: number; cD: number; eD: number; }

export function subsetCoordsOf(c: Cubie): SubsetCoords {
  const cposU = [0, 0, 0, 0], cposD = [0, 0, 0, 0], eposU = [0, 0, 0, 0], eposD = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    cposU[i] = c.cp.indexOf(i);
    cposD[i] = c.cp.indexOf(i + 4);
    eposU[i] = c.ep.indexOf(i);
    eposD[i] = c.ep.indexOf(i + 4);
  }
  return {
    cU: subsetRank(cposU), eU: subsetRank(eposU),
    cD: subsetRank(cposD), eD: subsetRank(eposD),
  };
}

// ---------------------------------------------------------------------------
// Two-phase IDA* search.
//
// Phase 1: IDA* over all 18 moves to reach G1 (twist = flip = slice = 0),
// guided by the max of the three two-coordinate pruning tables. Whenever a
// G1 state is reached, phase 2 is tried with the remaining depth.
// Phase 2: IDA* over U/D quarter turns and half turns on R/L/F/B to solve,
// guided by the max of the corner/edge pruning tables.
// Move order is fixed and no clock is read anywhere: the work is bounded by
// node counts, so the search is fully deterministic.
// ---------------------------------------------------------------------------
export class TwoPhase {
  tables: Tables;
  nodes = 0;
  nodeLimit = 0;
  aborted = false;
  private path1: number[] = [];
  private path2: number[] = [];
  private solution: number[] | null = null;
  // Phase-2 failures: state key -> greatest remaining depth that failed there.
  // A state that failed at depth r also fails at any depth <= r.
  private failMemo = new Map<number, number>();
  // Cap on the memo so its memory stays bounded on the 512 MB grader.
  private static readonly FAIL_MEMO_MAX = 1_000_000; // ~50-80 MB in V8; keeps peak RSS well under the 512 MB container limit
  // The cube being solved, and a scratch cube for replaying the phase-1 prefix
  // when a G1 state is reached (see dfs1).
  private start: Cubie = solvedCubie();
  private scratch: Cubie = solvedCubie();

  constructor(tables: Tables) {
    this.tables = tables;
  }

  private h1(tw: number, fl: number, sl: number): number {
    const t = this.tables;
    const a = t.twistFlipPrun[tw * 2048 + fl];
    const b = t.sliceTwistPrun[sl * 2187 + tw];
    const c = t.sliceFlipPrun[sl * 2048 + fl];
    return a > b ? (a > c ? a : c) : (b > c ? b : c);
  }

  private h2(cp: number, eud: number, ee: number, cU: number, eU: number, cD: number, eD: number): number {
    const t = this.tables;
    const a = t.cpPrun[cp];
    const b = t.epUDPrun[eud];
    const c = t.epEPrun[ee];
    const d = t.cpEPrun[cp * 24 + ee];
    const e = t.epUDEPrun[eud * 24 + ee];
    let m = a > b ? a : b;
    if (c > m) m = c;
    if (d > m) m = d;
    if (e > m) m = e;
    const f = t.pdbUU[cU * SUB_N + eU];
    if (f > m) m = f;
    const g = t.pdbDD[cD * SUB_N + eD];
    if (g > m) m = g;
    const h = t.pdbUD[cU * SUB_N + eD];
    if (h > m) m = h;
    const j = t.pdbDU[cD * SUB_N + eU];
    if (j > m) m = j;
    return m;
  }

  // The phase-2 coordinates (cp, epUD, epE, subset coordinates) of the G1
  // state reached by the current phase-1 prefix. The edge coordinates are
  // only defined inside G1 (the E edges must sit in the E slice for
  // epUD/epE to mean anything), so they are not tracked through phase 1:
  // the prefix is replayed from the starting cube instead, which also
  // gives cp for free.
  private g1Coords(): Coords & SubsetCoords {
    const s = this.scratch;
    s.cp = this.start.cp.slice(); s.co = this.start.co.slice();
    s.ep = this.start.ep.slice(); s.eo = this.start.eo.slice();
    for (const m of this.path1) applyMoveTo(s, m);
    return { ...coordsOf(s), ...subsetCoordsOf(s) };
  }

  private dfs2(cp: number, eud: number, ee: number, cU: number, eU: number, cD: number, eD: number, depthLeft: number, lastFace: number): boolean {
    this.nodes++;
    if (this.nodes > this.nodeLimit) { this.aborted = true; return false; }
    if (this.h2(cp, eud, ee, cU, eU, cD, eD) > depthLeft) return false;
    if (cp === 0 && eud === 0 && ee === 0) {
      this.solution = this.path1.concat(this.path2);
      return true;
    }
    if (depthLeft === 0) return false;
    const t = this.tables;
    for (let k = 0; k < PHASE2_MOVES.length; k++) {
      const m = PHASE2_MOVES[k];
      const face = FACE_OF(m);
      if (face === lastFace) continue;
      if (OPPOSITE[face] === lastFace && face < lastFace) continue;
      const ncp = t.cpMove[cp * 18 + m];
      const neud = t.epUDMove[eud * 18 + m];
      const nee = t.epEMove[ee * 18 + m];
      const ncU = t.cUMove[cU * 10 + k];
      const neU = t.eUMove[eU * 10 + k];
      const ncD = t.cDMove[cD * 10 + k];
      const neD = t.eDMove[eD * 10 + k];
      this.path2.push(m);
      if (this.dfs2(ncp, neud, nee, ncU, neU, ncD, neD, depthLeft - 1, face)) return true;
      this.path2.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  // Phase 2 with iterative deepening on its own depth: try the shallowest
  // phase-2 depths first, so the first solution found is a short one.
  private phase2(cp: number, eud: number, ee: number, cU: number, eU: number, cD: number, eD: number, limit: number): boolean {
    const key = (cp * 40320 + eud) * 24 + ee;
    const failedAt = this.failMemo.get(key);
    if (failedAt !== undefined && limit <= failedAt) return false;
    const lo = this.h2(cp, eud, ee, cU, eU, cD, eD);
    for (let d2 = lo; d2 <= limit; d2++) {
      this.path2.length = 0;
      if (this.dfs2(cp, eud, ee, cU, eU, cD, eD, d2, -1)) return true;
      if (this.aborted) return false;
    }
    if (!this.aborted) this.failMemo.set(key, limit);
    return false;
  }

  private dfs1(tw: number, fl: number, sl: number,
               depthLeft: number, lastFace: number, maxDepth: number): boolean {
    this.nodes++;
    if (this.nodes > this.nodeLimit) { this.aborted = true; return false; }
    if (this.h1(tw, fl, sl) > depthLeft) return false;
    if (tw === 0 && fl === 0 && sl === 0) {
      const used = this.d1Limit - depthLeft;
      const g = this.g1Coords();
      if (this.phase2(g.cp, g.eud, g.ee, g.cU, g.eU, g.cD, g.eD, maxDepth - used)) return true;
      if (this.aborted) return false;
    }
    if (depthLeft === 0) return false;
    const t = this.tables;
    for (let m = 0; m < 18; m++) {
      const face = FACE_OF(m);
      if (face === lastFace) continue;
      if (OPPOSITE[face] === lastFace && face < lastFace) continue;
      const ntw = t.twistMove[tw * 18 + m];
      const nfl = t.flipMove[fl * 18 + m];
      const nsl = t.sliceMove[sl * 18 + m];
      this.path1.push(m);
      if (this.dfs1(ntw, nfl, nsl, depthLeft - 1, face, maxDepth)) return true;
      this.path1.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  private d1Limit = 0;

  // Search for a solution of length at most maxDepth. Returns the moves or
  // null. Node use is capped by nodeLimit (counted from this.nodes at entry).
  // Phase 1 uses iterative deepening on its own depth, so shallow phase-1
  // sequences are tried before deep ones: a single deep-first search would
  // wander for millions of nodes before ever trying the short prefixes.
  //
  // The phase-2 fail memo is deliberately NOT cleared here: it is keyed by
  // the phase-2 coordinates (cp, epUD, epE), which form a self-contained
  // subproblem, so "this state failed at limit L" stays true for every later
  // search and every later cube. Keeping it across the shortening loop (and
  // across cubes) avoids re-proving the same phase-2 failures. It is
  // deterministic: the memo contents depend only on the fixed search order
  // and budgets, never on the wall clock. To bound memory, it is cleared
  // once it grows past FAIL_MEMO_MAX entries.
  search(cube: Cubie, coords: Coords, maxDepth: number, nodeLimit: number): number[] | null {
    this.start = cube;
    this.nodeLimit = nodeLimit;
    this.aborted = false;
    this.solution = null;
    this.path1.length = 0;
    this.path2.length = 0;
    if (this.failMemo.size > TwoPhase.FAIL_MEMO_MAX) this.failMemo.clear();
    for (let d1 = 0; d1 <= maxDepth; d1++) {
      this.d1Limit = d1;
      this.path1.length = 0;
      this.path2.length = 0;
      if (this.dfs1(coords.tw, coords.fl, coords.sl, d1, -1, maxDepth)) return this.solution;
      if (this.aborted) return null;
    }
    return null;
  }

  // A G1 state found by phase-1 enumeration, with the shortest prefix that
  // reaches it and its phase-2 lower bound.
  enumerateG1(cube: Cubie, coords: Coords, maxDepth: number, nodeLimit: number): { states: G1State[]; nodes: number; aborted: boolean } {
    this.start = cube;
    this.nodeLimit = nodeLimit;
    this.aborted = false;
    const startNodes = this.nodes;
    const best = new Map<number, G1State>();
    const prefix: number[] = [];
    const t = this.tables;
    const dfs = (tw: number, fl: number, sl: number, depthLeft: number, lastFace: number): void => {
      this.nodes++;
      if (this.nodes - startNodes > nodeLimit) { this.aborted = true; return; }
      if (this.h1(tw, fl, sl) > depthLeft) return;
      if (tw === 0 && fl === 0 && sl === 0) {
        // Replay the prefix to get the phase-2 coordinates of this G1 state.
        const s = this.scratch;
        s.cp = this.start.cp.slice(); s.co = this.start.co.slice();
        s.ep = this.start.ep.slice(); s.eo = this.start.eo.slice();
        for (const m of prefix) applyMoveTo(s, m);
        const g = coordsOf(s);
        const sub = subsetCoordsOf(s);
        const key = (g.cp * 40320 + g.eud) * 24 + g.ee;
        const prev = best.get(key);
        if (prev === undefined || prefix.length < prev.prefix.length) {
          best.set(key, { prefix: prefix.slice(), cp: g.cp, eud: g.eud, ee: g.ee,
                          cU: sub.cU, eU: sub.eU, cD: sub.cD, eD: sub.eD,
                          h2: this.h2(g.cp, g.eud, g.ee, sub.cU, sub.eU, sub.cD, sub.eD) });
        }
        return; // stop here: a longer prefix through this G1 state cannot
        // beat the solution that starts phase 2 here (triangle inequality).
      }
      if (depthLeft === 0) return;
      for (let m = 0; m < 18; m++) {
        const face = FACE_OF(m);
        if (face === lastFace) continue;
        if (OPPOSITE[face] === lastFace && face < lastFace) continue;
        prefix.push(m);
        dfs(t.twistMove[tw * 18 + m], t.flipMove[fl * 18 + m], t.sliceMove[sl * 18 + m], depthLeft - 1, face);
        prefix.pop();
        if (this.aborted) return;
      }
    };
    dfs(coords.tw, coords.fl, coords.sl, maxDepth, -1);
    const states = [...best.values()].sort((a, b) => (a.prefix.length + a.h2) - (b.prefix.length + b.h2));
    return { states, nodes: this.nodes - startNodes, aborted: this.aborted };
  }

  // Try phase 2 on one G1 state with the given prefix. Returns the full
  // solution (prefix + phase-2 moves) or null. Node use is capped by
  // nodeLimit (counted from this.nodes at entry).
  solveG1(prefix: number[], cp: number, eud: number, ee: number, cU: number, eU: number, cD: number, eD: number, limit: number, nodeLimit: number): number[] | null {
    this.nodeLimit = nodeLimit;
    this.aborted = false;
    this.solution = null;
    this.path1 = prefix.slice();
    this.path2.length = 0;
    if (this.failMemo.size > TwoPhase.FAIL_MEMO_MAX) this.failMemo.clear();
    if (this.phase2(cp, eud, ee, cU, eU, cD, eD, limit)) return this.solution;
    return null;
  }

  // Phase-1 lower bound for a state (used to order orientations).
  bound1(coords: Coords): number {
    return this.h1(coords.tw, coords.fl, coords.sl);
  }
}

// ---------------------------------------------------------------------------
// Whole-cube orientations. A rotation is a 3x3 signed permutation matrix with
// determinant +1 (24 of them). Each facelet has a 3D position and an outward
// normal; rotating the cube permutes facelets, and maps each face to another
// face, clockwise turns staying clockwise as seen from outside the face.
// Solving the rotated cube and mapping each move's face back through the
// inverse rotation solves the original cube.
// ---------------------------------------------------------------------------
interface Vec { x: number; y: number; z: number; }

const FACELET_GEOM: { pos: Vec; normal: Vec }[] = (() => {
  const g: { pos: Vec; normal: Vec }[] = new Array(54);
  const put = (idx: number, pos: Vec, normal: Vec): void => { g[idx] = { pos, normal }; };
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    put(r * 3 + c, { x: c - 1, y: 1, z: r - 1 }, { x: 0, y: 1, z: 0 }); // U
    put(9 + r * 3 + c, { x: 1, y: 1 - r, z: 1 - c }, { x: 1, y: 0, z: 0 }); // R
    put(18 + r * 3 + c, { x: c - 1, y: 1 - r, z: 1 }, { x: 0, y: 0, z: 1 }); // F
    put(27 + r * 3 + c, { x: c - 1, y: -1, z: 1 - r }, { x: 0, y: -1, z: 0 }); // D
    put(36 + r * 3 + c, { x: -1, y: 1 - r, z: c - 1 }, { x: -1, y: 0, z: 0 }); // L
    put(45 + r * 3 + c, { x: 1 - c, y: 1 - r, z: -1 }, { x: 0, y: 0, z: -1 }); // B
  }
  return g;
})();

const FACE_NORMAL: Vec[] = [
  { x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 },
  { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 },
];

const keyOf = (v: Vec): string => `${v.x},${v.y},${v.z}`;
const GEOM_INDEX = new Map<string, number>();
for (let i = 0; i < 54; i++) GEOM_INDEX.set(keyOf(FACELET_GEOM[i].pos) + '|' + keyOf(FACELET_GEOM[i].normal), i);
const FACE_BY_NORMAL = new Map<string, number>();
for (let f = 0; f < 6; f++) FACE_BY_NORMAL.set(keyOf(FACE_NORMAL[f]), f);

function applyMat(m: number[][], v: Vec): Vec {
  return {
    x: m[0][0] * v.x + m[0][1] * v.y + m[0][2] * v.z,
    y: m[1][0] * v.x + m[1][1] * v.y + m[1][2] * v.z,
    z: m[2][0] * v.x + m[2][1] * v.y + m[2][2] * v.z,
  };
}

export interface Rotation {
  // perm[i] = index in the original string of the facelet now at position i.
  perm: number[];
  // faceMap[f] = face that face f's moves become after the inverse rotation.
  invFace: number[];
}

export function buildRotations(): Rotation[] {
  const dirs: Vec[] = [
    { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 },
  ];
  const cross = (a: Vec, b: Vec): Vec => ({
    x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x,
  });
  const out: Rotation[] = [];
  for (const ux of dirs) {
    for (const fy of dirs) {
      if (ux.x * fy.x + ux.y * fy.y + ux.z * fy.z !== 0) continue; // must be perpendicular
      const fz = cross(ux, fy);
      // Columns are the images of e_x, e_y, e_z.
      const m = [
        [ux.x, fy.x, fz.x],
        [ux.y, fy.y, fz.y],
        [ux.z, fy.z, fz.z],
      ];
      // Inverse rotation matrix (transpose, since M is orthogonal).
      const mi = [
        [m[0][0], m[1][0], m[2][0]],
        [m[0][1], m[1][1], m[2][1]],
        [m[0][2], m[1][2], m[2][2]],
      ];
      const perm = new Array<number>(54);
      for (let i = 0; i < 54; i++) {
        const src = applyMat(mi, FACELET_GEOM[i].pos);
        const srcN = applyMat(mi, FACELET_GEOM[i].normal);
        perm[i] = GEOM_INDEX.get(keyOf(src) + '|' + keyOf(srcN))!;
      }
      const invFace = new Array<number>(6);
      for (let f = 0; f < 6; f++) {
        const back = applyMat(mi, FACE_NORMAL[f]);
        invFace[f] = FACE_BY_NORMAL.get(keyOf(back))!;
      }
      out.push({ perm, invFace });
    }
  }
  return out;
}

// Rotate a facelet string: out[i] = s[perm[i]].
export function rotateFacelets(s: string, rot: Rotation): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[i] = s[rot.perm[i]];
  return out.join('');
}

// A rotated facelet string has permuted centres, which fromFacelets rejects
// (it wants the canonical orientation: U on top, F in front). Relabel the six
// colours by the centres, so the string names the same cube as seen from the
// new orientation and parses again. The move remap is rot.invFace: a move on
// face f of the relabelled cube is a move on the original face whose centre
// colour now sits at f.
export function canonicalizeRotated(s: string, rot: Rotation): string {
  const r = rotateFacelets(s, rot);
  const relabel: Record<string, string> = {};
  for (let f = 0; f < 6; f++) relabel[r[9 * f + 4]] = FACES[f];
  return r.split('').map((ch) => relabel[ch]).join('');
}

// Map a solution found on the rotated cube back to the original orientation.
export function unrotateMoves(moves: number[], rot: Rotation): number[] {
  return moves.map((m) => rot.invFace[FACE_OF(m)] * 3 + (m % 3));
}

// The inverse of a cubie state: the cube that the inverse scramble makes.
// If T solves the inverse cube, T^{-1} solves the original cube with the
// same length — but the two-phase optimum of the inverse can differ by 1-2
// moves, so solving both sides is worth the nodes.
export function invertCubie(c: Cubie): Cubie {
  const cp = new Array<number>(8), co = new Array<number>(8);
  const ep = new Array<number>(12), eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}

// Invert a move sequence: reverse the order and invert each move.
export function invertMoves(moves: number[]): number[] {
  return moves.slice().reverse().map((m) => {
    const f = FACE_OF(m), p = m % 3;
    return f * 3 + (p === 1 ? 1 : 2 - p);
  });
}

// ---------------------------------------------------------------------------
// Driver: solve one cube as short as the node budget allows.
// ---------------------------------------------------------------------------
export interface SolveResult { moves: number[] | null; nodes: number; }

// The 24 whole-cube rotations collapse to 3 distinct two-phase
// decompositions: only which axis is U/D matters, not the rotation around
// it (8 rotations share each UD axis). One representative per axis, with
// the identity axis first.
export function axisRepresentatives(rotations: Rotation[]): Rotation[] {
  const byAxis = new Map<number, Rotation>();
  for (const rot of rotations) {
    const uFace = Math.floor(rot.perm[4] / 9); // original face now at U centre
    const axis = Math.min(uFace, (uFace + 3) % 6); // U<->D is the same axis
    if (!byAxis.has(axis)) byAxis.set(axis, rot);
  }
  const reps = [...byAxis.values()];
  // Identity axis first: the representative whose permutation is the identity.
  reps.sort((a, b) => {
    const aId = a.perm.every((p, i) => p === i) ? 0 : 1;
    const bId = b.perm.every((p, i) => p === i) ? 0 : 1;
    return aId - bId;
  });
  return reps;
}

// Solve one cube as short as the node budget allows. Strategy, in three
// phases that share one node budget (bounds by nodes only, never the wall
// clock, so the output is deterministic):
//   Phase A: enumerate G1 states to phase-1 depth 11 on all 3 UD axes, on
//     the cube and on its inverse, and try phase 2 on them best-first,
//     always asking for one move shorter than the best solution so far.
//     Depth 11 is cheap (~1M nodes/axis) and already finds 17-20 move
//     solutions for most cubes. The inverse side matters: its two-phase
//     optimum can differ by 1-2 moves (practice: i002 19 -> 17,
//     i006/i007 20 -> 19, i010 19 -> 17).
//   Phase B: if the best is still 18 moves or longer, repeat at depth 12,
//     most promising side first, best two axes per side (ordered by the
//     depth-11 lower bound), stopping at the first axis that improves the
//     best. Depth 12 costs ~10x the nodes but regularly finds 16-19 move
//     solutions a different axis missed at depth 11 (practice: i003
//     20 -> 16, i002 19 -> 17, i007 20 -> 19). Cubes already at 17 or
//     shorter skip Phase B: it never improved one on the practice set and
//     would only burn nodes.
//   Phase C: if the best is still 20 moves or longer, repeat at depth 13,
//     axes in index order (original orientation first), stopping when the
//     best reaches 18. Depth 13 costs ~5x depth 12 per axis, but its state
//     set contains prefix-13 G1 states depth 12 never sees, and those can
//     be dramatically better (practice: i004 20 -> 15 on the second axis,
//     i009 20 -> 19 on the first).
//   Fallback: if nothing was found at all, plain depth-first search.
// A different UD axis can change the answer by 1-4 moves because the
// two-phase split itself depends on which faces are U/D; that is why the
// axes are worth the nodes. Bounds by nodes only, never the wall clock,
// so the output is deterministic.
export function solveCube(tp: TwoPhase, rotations: Rotation[], facelets: string,
                          par: number, nodeBudget: number, chunk: number): SolveResult {
  void par;
  const cube = fromFacelets(facelets);
  if (cube === null) return { moves: null, nodes: 0 };
  let spent = 0;
  let best: number[] | null = null;
  const axes = axisRepresentatives(rotations);
  const invFacelets = toFacelets(invertCubie(cube));
  const sides = [
    { name: 'orig', facelets, minLb: 99, axisLb: [99, 99, 99] },
    { name: 'inv', facelets: invFacelets, minLb: 99, axisLb: [99, 99, 99] },
  ];

  // Enumerate G1 states for one side+axis at one phase-1 depth and try
  // phase 2 on them best-first, updating `best` (and `spent`) in place.
  // Only looks for solutions shorter than the current best. Returns the
  // axis's best lower bound and whether it improved `best`.
  const tryAxis = (side: { name: string; facelets: string }, rot: Rotation, depth: number): { minLb: number; improved: boolean } => {
    const before = best === null ? Infinity : best.length;
    const canon = canonicalizeRotated(side.facelets, rot);
    const rcube = fromFacelets(canon);
    if (rcube === null) return { minLb: 99, improved: false };
    const coords = coordsOf(rcube);
    tp.nodes = 0;
    const { states } = tp.enumerateG1(rcube, coords, depth, Math.max(0, nodeBudget - spent));
    spent += tp.nodes;
    let minLb = 99;
    for (const st of states) { const lb = st.prefix.length + st.h2; if (lb < minLb) minLb = lb; }
    for (const st of states) {
      const lb = st.prefix.length + st.h2;
      if (best !== null && lb >= best.length) break; // cannot improve
      const target = best === null ? 21 : best.length - 1;
      const limit = target - st.prefix.length;
      if (limit < st.h2) continue; // even the lower bound does not fit
      if (spent >= nodeBudget) break;
      tp.nodes = 0;
      const sol = tp.solveG1(st.prefix, st.cp, st.eud, st.ee, st.cU, st.eU, st.cD, st.eD, limit, Math.min(chunk, nodeBudget - spent));
      spent += tp.nodes;
      if (sol !== null) {
        // Map the solution back: first undo the rotation, then (for the
        // inverse side) invert the move sequence.
        let moves = unrotateMoves(sol, rot);
        if (side.name === 'inv') moves = invertMoves(moves);
        if (best === null || moves.length < best.length) best = moves;
        if (best.length <= 14) break; // 14 moves scores 1,000 at any par (14-16)
      }
    }
    return { minLb, improved: best !== null && best.length < before };
  };

  // Phase A: depth 11 on all 3 axes, both sides, remembering each axis's
  // lower bound.
  for (const side of sides) {
    for (let ai = 0; ai < axes.length; ai++) {
      if (spent >= nodeBudget) break;
      const r = tryAxis(side, axes[ai], 11);
      side.axisLb[ai] = r.minLb;
      if (r.minLb < side.minLb) side.minLb = r.minLb;
      if (best !== null && best.length <= 14) break;
    }
    if (best !== null && best.length <= 14) break;
  }
  // Phase B: depth 12, most promising side first (lowest depth-11 lower
  // bound), best two axes per side, stopping at the first axis that
  // improves the best. Skipped when the best is already 17 or shorter.
  // A side is skipped only when its depth-11 lower bound STRICTLY exceeds
  // the best: the bound is over the depth-11 states, but depth 12 can
  // still find a shorter solution (its state set is larger), so skipping
  // on equality loses real solutions (measured: i003's 16).
  if (best === null || best.length >= 18) {
    const order = [...sides].sort((a, b) => a.minLb - b.minLb);
    for (const side of order) {
      if (best !== null && best.length <= 14) break;
      if (best !== null && side.minLb > best.length) continue;
      const aix = axes.map((_, i) => i).sort((a, b) => side.axisLb[a] - side.axisLb[b]).slice(0, 2);
      for (const ai of aix) {
        if (spent >= nodeBudget) break;
        const r = tryAxis(side, axes[ai], 12);
        if (best !== null && best.length <= 14) break;
        if (r.improved) break;
        if (best !== null && side.minLb > best.length) break;
      }
    }
  }
  // Phase C: depth 13, only for cubes still at 20 moves or longer, axes
  // in index order (original orientation first), stopping when the best
  // reaches 18 or the budget runs out.
  if (best !== null && best.length >= 20) {
    for (const side of sides) {
      for (let ai = 0; ai < axes.length; ai++) {
        if (spent >= nodeBudget) break;
        if (best !== null && best.length <= 18) break;
        tryAxis(side, axes[ai], 13);
      }
      if (best !== null && best.length <= 18) break;
      if (spent >= nodeBudget) break;
    }
  }
  if (best === null) {
    // Nothing found (should not happen for these cubes): fall back to a
    // plain depth-first search at a loose depth.
    const coords = coordsOf(cube);
    let depth = 21;
    while (spent < nodeBudget) {
      tp.nodes = 0;
      const sol = tp.search(cube, coords, depth, Math.min(chunk, nodeBudget - spent));
      spent += tp.nodes;
      if (sol !== null) { best = sol; break; }
      if (tp.aborted) break;
      if (depth < 23) { depth += 2; continue; }
      break;
    }
  }
  return { moves: best, nodes: spent };
}
