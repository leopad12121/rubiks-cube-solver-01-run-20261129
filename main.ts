// Rubik's Cube solver for the rubiks-cube-solver-01-run-20261129 bounty.
//
// A Kociemba two-phase solver written from scratch in plain JavaScript (run as
// main.ts under Node 22's type stripping). It reads each /input/<id>/cube.txt
// (54-letter facelet string, Kociemba order U,R,F,D,L,B) and writes
// /output/<id>/solution.txt with a short move string in the half-turn metric.
//
// Phase 1 reaches the subgroup G1 (corners and edges oriented, the four
// UD-slice edges in the slice) using the combined pruning tables
// twist+slice and flip+slice, built at runtime by breadth-first search.
// Phase 2 solves inside G1 with corner/edge/slice-permutation pruning tables,
// also built at runtime. No lookup tables are shipped: the whole repository
// is this file plus a README and a licence.
//
// Determinism: the search is budgeted by a fixed number of nodes, never by
// the wall clock. The program reads no clock, no environment variable and no
// file outside /bot, /input and /output as a source of variation, so two runs
// on the same set write byte-identical output.
//
// The 60-second wall for the whole set is budgeted as a fixed node budget
// shared across the ten cubes (with rollover: each cube gets the remaining
// budget divided by the cubes left). The solver first finds any solution of
// at most 22 moves, then keeps trying one move shorter while budget remains.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------
// Faces U R F D L B are 0..5. A move is face*3 + power: 0 a clockwise quarter
// turn, 1 a half turn, 2 a counter-clockwise quarter turn. A cube state is
// (cp, co, ep, eo): cp[i] the corner cubie at position i, co[i] its twist,
// ep[i] the edge cubie at position i, eo[i] its flip. Applying a move M to a
// state S gives S' with S'.cp[to] = S.cp[M.cp[to]] and
// S'.co[to] = (S.co[M.cp[to]] + M.co[to]) % 3, and the same pattern for edges.

const FACES = 'URFDLB';
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face

// The six clockwise quarter turns, as cubie permutations and orientation
// changes. This is the definition of what a face turn does (the same data
// the competition's generator and checker use to define the 18 moves).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Compose two transforms: apply A, then B.
function compose(A, B) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = A.cp[B.cp[to]];
    co[to] = (A.co[B.cp[to]] + B.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = A.ep[B.ep[to]];
    eo[to] = (A.eo[B.ep[to]] + B.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

const IDENTITY = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

// The 18 moves: move m = BASIC[m/3] applied (m%3 + 1) times.
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let t = IDENTITY;
  for (let power = 0; power < 3; power++) {
    t = compose(t, BASIC[face]);
    MOVES.push(t);
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Phase-2 moves (the moves that stay inside G1): U, U2, U', D, D2, D',
// R2, L2, F2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Facelet strings
// ---------------------------------------------------------------------------
// Corner positions URF UFL ULB UBR DFR DLF DBL DRB, each with its three
// facelet indices in Kociemba order; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]]; const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  const cube = { cp, co, ep, eo };
  if (toFacelets(cube) !== s) return null;
  return cube;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner orientation: base-3 number over co[0..6] (co[7] follows from the sum).
function encodeTwist(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function decodeTwist(t, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}

// Edge orientation: base-2 number over eo[0..10].
function encodeFlip(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function decodeFlip(f, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f >>= 1; }
  eo[11] = sum % 2;
}

// UD-slice edges (ep values 8..11): rank of their 4 positions among the 12.
function encodeSlice(ep) {
  const pos = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) pos.push(p);
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
function decodeSlice(rank) {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (p < 11 && binom(p + 1, j + 1) <= r) p++;
    pos[j] = p;
    r -= binom(p, j + 1);
  }
  return pos;
}

// Permutation coordinate: factorial number system over p[0..n-1].
function encodePerm(p) {
  const n = p.length;
  let c = 0;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    c = c * (n - i) + s;
  }
  return c;
}
function decodePerm(c, n, out) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const s = (c / f) | 0;
    c -= s * f;
    out[i] = avail[s];
    avail.splice(s, 1);
  }
}

// Corner permutation (0..40319) and UD-edge permutation (0..40319, the eight
// edges UR UF UL UB DR DF DL DB over positions 0..7).
const encodeCP = (cp) => encodePerm(cp);
const encodeEP = (ep) => encodePerm(ep.slice(0, 8));
// Slice-edge permutation (0..23): the four slice edges over positions 8..11.
const encodeSP = (ep) => encodePerm([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);

// ---------------------------------------------------------------------------
// Tables (built once at startup, by breadth-first search from the solved cube)
// ---------------------------------------------------------------------------
const TWIST_N = 2187; const FLIP_N = 2048; const SLICE_N = 495;
const CP_N = 40320; const EP_N = 40320; const SP_N = 24;
// The slice coordinate of the solved cube: the four slice edges sit at
// positions 8, 9, 10, 11, whose combination rank is 494 (not 0).
const SLICE_SOLVED = 494;

let T = null; // all tables, built lazily

function buildTables() {
  const t = {};

  // Move tables for the phase-1 coordinates.
  t.twistMove = new Uint16Array(TWIST_N * 18);
  t.flipMove = new Uint16Array(FLIP_N * 18);
  t.sliceMove = new Uint16Array(SLICE_N * 18);
  {
    const co = new Array(8); const nco = new Array(8);
    for (let v = 0; v < TWIST_N; v++) {
      decodeTwist(v, co);
      for (let m = 0; m < 18; m++) {
        const M = MOVES[m];
        for (let to = 0; to < 8; to++) nco[to] = (co[M.cp[to]] + M.co[to]) % 3;
        t.twistMove[v * 18 + m] = encodeTwist(nco);
      }
    }
    const eo = new Array(12); const neo = new Array(12);
    for (let v = 0; v < FLIP_N; v++) {
      decodeFlip(v, eo);
      for (let m = 0; m < 18; m++) {
        const M = MOVES[m];
        for (let to = 0; to < 12; to++) neo[to] = (eo[M.ep[to]] + M.eo[to]) % 2;
        t.flipMove[v * 18 + m] = encodeFlip(neo);
      }
    }
    for (let v = 0; v < SLICE_N; v++) {
      const pos = decodeSlice(v);
      const inSlice = new Array(12).fill(false);
      for (const p of pos) inSlice[p] = true;
      for (let m = 0; m < 18; m++) {
        const M = MOVES[m];
        const npos = [];
        for (let to = 0; to < 12; to++) if (inSlice[M.ep[to]]) npos.push(to);
        let r = 0;
        for (let j = 0; j < 4; j++) r += binom(npos[j], j + 1);
        t.sliceMove[v * 18 + m] = r;
      }
    }
  }

  // Move table for the corner permutation over all eighteen moves (used for
  // the total-distance bound below). The corner permutation is closed under
  // every move, so this table is exact. (The UD-edge permutation is NOT
  // closed: a non-phase-2 move can put a slice edge on a UD position, so no
  // such table is built for it.)
  t.cpMove18 = new Uint16Array(CP_N * 18);
  {
    const p = new Array(8); const np = new Array(8);
    for (let v = 0; v < CP_N; v++) {
      decodePerm(v, 8, p);
      for (let m = 0; m < 18; m++) {
        const M = MOVES[m];
        for (let to = 0; to < 8; to++) np[to] = p[M.cp[to]];
        t.cpMove18[v * 18 + m] = encodePerm(np);
      }
    }
  }
  t.cpMove2 = new Uint16Array(CP_N * 10);
  t.epMove2 = new Uint16Array(EP_N * 10);
  {
    const p = new Array(8); const np = new Array(8);
    for (let v = 0; v < CP_N; v++) {
      decodePerm(v, 8, p);
      for (let j = 0; j < 10; j++) {
        const M = MOVES[P2_MOVES[j]];
        for (let to = 0; to < 8; to++) np[to] = p[M.cp[to]];
        t.cpMove2[v * 10 + j] = encodePerm(np);
      }
    }
    for (let v = 0; v < EP_N; v++) {
      decodePerm(v, 8, p);
      for (let j = 0; j < 10; j++) {
        const M = MOVES[P2_MOVES[j]];
        for (let to = 0; to < 8; to++) np[to] = p[M.ep[to]];
        t.epMove2[v * 10 + j] = encodePerm(np);
      }
    }
  }
  t.spMove2 = new Uint16Array(SP_N * 10);
  {
    const q = new Array(4); const nq = new Array(4);
    for (let v = 0; v < SP_N; v++) {
      decodePerm(v, 4, q);
      for (let j = 0; j < 10; j++) {
        const M = MOVES[P2_MOVES[j]];
        for (let i = 0; i < 4; i++) nq[i] = q[M.ep[8 + i] - 8];
        t.spMove2[v * 10 + j] = encodePerm(nq);
      }
    }
  }

  // Total-distance bound: the corner permutation distance using all eighteen
  // moves is a lower bound on the total moves still needed from any state,
  // since solving the cube must fix that permutation. It is much stronger
  // than the phase-1 bound alone (whose tables peak at 9 while a solution
  // needs up to 18 moves), and it is what makes deep phase-1 prefixes
  // tractable: a branch whose remaining total already exceeds the depth
  // limit is pruned wherever it is.
  function bfsPrune18(n, moveTable) {
    const dist = new Uint8Array(n).fill(255);
    const queue = new Int32Array(n);
    dist[0] = 0; queue[0] = 0;
    let head = 0; let tail = 1;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      const base = cur * 18;
      for (let m = 0; m < 18; m++) {
        const nn = moveTable[base + m];
        if (dist[nn] === 255) { dist[nn] = d + 1; queue[tail++] = nn; }
      }
    }
    return dist;
  }
  t.cpPrune18 = bfsPrune18(CP_N, t.cpMove18);

  // Pruning tables, phase 1: breadth-first search from the solved coordinate
  // over the combined (twist, slice) and (flip, slice) coordinates. A value
  // is the exact distance in that projected space, hence a lower bound on
  // the true phase-1 distance. (twist, slice) is indexed twist * 495 + slice.
  // The search starts at the solved coordinate (twist 0, slice 494).
  t.tsPrune = new Uint8Array(TWIST_N * SLICE_N).fill(255);
  {
    const dist = t.tsPrune;
    const queue = new Int32Array(TWIST_N * SLICE_N);
    dist[SLICE_SOLVED] = 0; queue[0] = SLICE_SOLVED;
    let head = 0; let tail = 1;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      const tw = (cur / SLICE_N) | 0; const sl = cur % SLICE_N;
      const twBase = tw * 18; const slBase = sl * 18;
      for (let m = 0; m < 18; m++) {
        const n = t.twistMove[twBase + m] * SLICE_N + t.sliceMove[slBase + m];
        if (dist[n] === 255) { dist[n] = d + 1; queue[tail++] = n; }
      }
    }
  }
  // (flip, slice): index = flip * 495 + slice, again from the solved state.
  t.fsPrune = new Uint8Array(FLIP_N * SLICE_N).fill(255);
  {
    const dist = t.fsPrune;
    const queue = new Int32Array(FLIP_N * SLICE_N);
    dist[SLICE_SOLVED] = 0; queue[0] = SLICE_SOLVED;
    let head = 0; let tail = 1;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      const fl = (cur / SLICE_N) | 0; const sl = cur % SLICE_N;
      const flBase = fl * 18; const slBase = sl * 18;
      for (let m = 0; m < 18; m++) {
        const n = t.flipMove[flBase + m] * SLICE_N + t.sliceMove[slBase + m];
        if (dist[n] === 255) { dist[n] = d + 1; queue[tail++] = n; }
      }
    }
  }

  // Pruning tables, phase 2: breadth-first search over each coordinate alone
  // with the ten phase-2 moves, and over the combined (corner permutation,
  // slice permutation) and (UD-edge permutation, slice permutation) pairs.
  // A combined value is the exact distance in that projected space, so it
  // dominates the separate coordinate distances and makes the phase-2
  // search's iterative-deepening proofs far cheaper.
  function bfsPrune2Pair(n1, n2, move1, move2) {
    const size = n1 * n2;
    const dist = new Uint8Array(size).fill(255);
    const queue = new Int32Array(size);
    dist[0] = 0; queue[0] = 0;
    let head = 0; let tail = 1;
    while (head < tail) {
      const cur = queue[head++];
      const d = dist[cur];
      const a = (cur / n2) | 0; const b = cur % n2;
      const b1 = a * 10; const b2 = b * 10;
      for (let j = 0; j < 10; j++) {
        const nn = move1[b1 + j] * n2 + move2[b2 + j];
        if (dist[nn] === 255) { dist[nn] = d + 1; queue[tail++] = nn; }
      }
    }
    return dist;
  }
  t.cpSpPrune = bfsPrune2Pair(CP_N, SP_N, t.cpMove2, t.spMove2);
  t.epSpPrune = bfsPrune2Pair(EP_N, SP_N, t.epMove2, t.spMove2);

  return t;
}

function tables() {
  if (T === null) T = buildTables();
  return T;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
// Allowed moves after a move on face `lastFace` (-1: no previous move).
// Two moves on the same face in a row collapse into one, so they are skipped;
// opposite faces commute, so after U only D (not the other way round) is
// tried, and likewise for R/L and F/B.
const P1_ALLOWED = [];
const P2_ALLOWED = [];
const P2_FIRST = [];
for (let lf = -1; lf < 6; lf++) {
  const l1 = []; const l2 = []; const lf2 = [];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lf) continue;
    if (lf >= 0 && f === OPP[lf] && f < lf) continue;
    l1.push(m);
  }
  for (let j = 0; j < 10; j++) {
    const f = (P2_MOVES[j] / 3) | 0;
    if (f === lf) continue;
    lf2.push(j);
    if (lf >= 0 && f === OPP[lf] && f < lf) continue;
    l2.push(j);
  }
  P1_ALLOWED[lf + 1] = l1;
  P2_ALLOWED[lf + 1] = l2;
  P2_FIRST[lf + 1] = lf2; // first phase-2 move: only the same face is barred
}

const BUDGET_ERR = Symbol('budget');

// Diagnostic counters (deterministic; they do not affect the output).
// p1: nodes spent in the phase-1 search; p2: nodes spent in phase 2;
// p2calls: phase-2 attempts; p2fail: phase-2 attempts that found nothing.
const DIAG = { p1: 0, p2: 0, p2calls: 0, p2fail: 0 };

// Depth-first phase-2 search with iterative deepening, so the first solution
// found for this phase-1 prefix is the shortest one for it. Returns the
// phase-2 length, or -1 when no completion within maxDepth exists.
function phase2(cp, ep, sp, maxDepth, lastFace, path, pathLen, budget) {
  const t = tables();
  const h0 = Math.max(t.cpSpPrune[cp * SP_N + sp], t.epSpPrune[ep * SP_N + sp]);
  DIAG.p2calls++;
  for (let d = h0; d <= maxDepth; d++) {
    if (dfs2(cp, ep, sp, 0, d, lastFace, true, path, pathLen, budget)) return d;
  }
  DIAG.p2fail++;
  return -1;
}

function dfs2(cp, ep, sp, depth, maxDepth, lastFace, first, path, pathLen, budget) {
  const t = tables();
  DIAG.p2++;
  if (++budget.nodes > budget.cap) throw BUDGET_ERR;
  const prune = Math.max(t.cpSpPrune[cp * SP_N + sp], t.epSpPrune[ep * SP_N + sp]);
  if (prune > maxDepth - depth) return false;
  if (prune === 0) return true;
  if (depth === maxDepth) return false;
  const moves = first ? P2_FIRST[lastFace + 1] : P2_ALLOWED[lastFace + 1];
  for (const j of moves) {
    path[pathLen + depth] = P2_MOVES[j];
    if (dfs2(
      t.cpMove2[cp * 10 + j], t.epMove2[ep * 10 + j], t.spMove2[sp * 10 + j],
      depth + 1, maxDepth, (P2_MOVES[j] / 3) | 0, false, path, pathLen, budget,
    )) return true;
  }
  return false;
}

// The cube after applying path[0..len-1] to cube0, as cubie arrays.
function stateAfterPath(cube0, path, len) {
  let cp = cube0.cp.slice(); let co = cube0.co.slice();
  let ep = cube0.ep.slice(); let eo = cube0.eo.slice();
  for (let i = 0; i < len; i++) {
    const M = MOVES[path[i]];
    const ncp = new Array(8); const nco = new Array(8);
    const nep = new Array(12); const neo = new Array(12);
    for (let to = 0; to < 8; to++) { ncp[to] = cp[M.cp[to]]; nco[to] = (co[M.cp[to]] + M.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { nep[to] = ep[M.ep[to]]; neo[to] = (eo[M.ep[to]] + M.eo[to]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}

// Search for a solution of at most D moves, depth-first by total depth: a
// phase-1 search bounded by D that tries phase 2 at every G1 node it
// reaches. Because phase-2 attempts are cheap with the combined pruning
// tables, the search finds a completing prefix after exploring only a small
// part of the tree; exhausting the tree proves no solution of at most D
// moves exists. Throws BUDGET_ERR on node exhaustion.
function searchTotal(D, budget, cube0, tw, fl, sl, path, result) {
  return dfs1t(tw, fl, sl, 0, D, -1, path, budget, cube0, result);
}

function dfs1t(tw, fl, sl, depth, maxDepth, lastFace, path, budget, cube0, result) {
  const t = tables();
  DIAG.p1++;
  if (++budget.nodes > budget.cap) throw BUDGET_ERR;
  const prune = Math.max(t.tsPrune[tw * SLICE_N + sl], t.fsPrune[fl * SLICE_N + sl]);
  if (prune > maxDepth - depth) return false;
  if (prune === 0) {
    const st = stateAfterPath(cube0, path, depth);
    const d2 = phase2(encodeCP(st.cp), encodeEP(st.ep), encodeSP(st.ep), maxDepth - depth, lastFace, path, depth, budget);
    if (d2 >= 0) { result.len = depth + d2; return true; }
  }
  if (depth === maxDepth) return false;
  for (const m of P1_ALLOWED[lastFace + 1]) {
    path[depth] = m;
    if (dfs1t(
      t.twistMove[tw * 18 + m], t.flipMove[fl * 18 + m], t.sliceMove[sl * 18 + m],
      depth + 1, maxDepth, (m / 3) | 0, path, budget, cube0, result,
    )) return true;
  }
  return false;
}

// Search for a solution of at most D moves. The phase-1 depth d1 is iterated
// from the heuristic lower bound upward: for each d1, a depth-first phase-1
// search bounded by d1 enumerates the G1 prefixes of exactly that length,
// and each is completed by a phase-2 search within D - d1. A G1 prefix of
// length d < d1 was already tried, with the same phase-2 limit, in the
// d1 = d round, so phase 2 is only attempted at depth d1. The search is
// pruned by the remaining phase-1 depth and by the total-distance bound
// (depth plus the bound must not exceed D). Returns true when a solution
// was found (its length in result.len), false when the search space is
// exhausted, which proves no solution of at most D moves exists. Throws
// BUDGET_ERR on node exhaustion.
function searchUpTo(D, budget, cube0, tw, fl, sl, cp, path, result) {
  const t = tables();
  const h1 = Math.max(t.tsPrune[tw * SLICE_N + sl], t.fsPrune[fl * SLICE_N + sl]);
  // A short solution's phase-1 prefix can be longer than the phase-1
  // distance (12): the prefix that reaches G1 is not necessarily the
  // shortest one, and the short solutions of a cube can need a prefix of
  // 13-16 moves. The total-distance bound is what keeps those deep
  // prefixes tractable, so the cap is 16, not 12.
  const d1max = Math.min(D, 16);
  for (let d1 = h1; d1 <= d1max; d1++) {
    if (dfs1b(tw, fl, sl, cp, 0, d1, D, -1, path, budget, cube0, result)) return true;
  }
  return false;
}

function dfs1b(tw, fl, sl, cp, depth, d1, D, lastFace, path, budget, cube0, result) {
  const t = tables();
  DIAG.p1++;
  if (++budget.nodes > budget.cap) throw BUDGET_ERR;
  const prune = Math.max(t.tsPrune[tw * SLICE_N + sl], t.fsPrune[fl * SLICE_N + sl]);
  if (prune > d1 - depth) return false;
  // Total-distance bound: however this state is finished, it needs at least
  // this many more moves, so a branch already over the depth limit is dead.
  const total = Math.max(prune, t.cpPrune18[cp]);
  if (depth + total > D) return false;
  if (depth === d1) {
    if (prune === 0) {
      const st = stateAfterPath(cube0, path, depth);
      const d2 = phase2(encodeCP(st.cp), encodeEP(st.ep), encodeSP(st.ep), D - depth, lastFace, path, depth, budget);
      if (d2 >= 0) { result.len = depth + d2; return true; }
    }
    return false;
  }
  for (const m of P1_ALLOWED[lastFace + 1]) {
    path[depth] = m;
    if (dfs1b(
      t.twistMove[tw * 18 + m], t.flipMove[fl * 18 + m], t.sliceMove[sl * 18 + m],
      t.cpMove18[cp * 18 + m],
      depth + 1, d1, D, (m / 3) | 0, path, budget, cube0, result,
    )) return true;
  }
  return false;
}

// Solve one cube within cubeBudget nodes. Returns { moves, nodes }.
// First finds any solution of at most 22 moves, then keeps trying one move
// shorter while budget remains. A pass that exhausts its search space proves
// no shorter solution exists, so the loop stops.
function solveCube(cube0, cubeBudget) {
  const t = tables();
  const budget = { nodes: 0, cap: cubeBudget };
  const tw = encodeTwist(cube0.co); const fl = encodeFlip(cube0.eo); const sl = encodeSlice(cube0.ep);
  const cp = encodeCP(cube0.cp);
  const path = new Array(40);
  const result = { len: -1 };
  // The fallback needs up to about 1.3M nodes on a hard cube, so its cap is
  // generous; the retry below only runs when it did not finish.
  const fallbackCap = Math.min(1500000, Math.floor(cubeBudget * 0.6));
  let best = null;
  budget.cap = fallbackCap;
  try {
    if (searchUpTo(22, budget, cube0, tw, fl, sl, cp, path, result)) {
      best = path.slice(0, result.len);
    }
  } catch (e) { if (e !== BUDGET_ERR) throw e; }
  if (best === null) {
    // The 22-move fallback did not finish in its cap (or proved none): retry
    // with the whole cube budget and a deeper limit.
    budget.cap = cubeBudget;
    try {
      if (searchUpTo(24, budget, cube0, tw, fl, sl, cp, path, result)) {
        best = path.slice(0, result.len);
      }
    } catch (e) { if (e !== BUDGET_ERR) throw e; }
  }
  if (best !== null) {
    while (budget.nodes < cubeBudget) {
      const D = best.length - 1;
      if (D < 17) break;
      budget.cap = cubeBudget;
      const res2 = { len: -1 };
      let found = false;
      try {
        found = searchUpTo(D, budget, cube0, tw, fl, sl, cp, path, res2);
      } catch (e) {
        if (e !== BUDGET_ERR) throw e;
        break; // node budget spent: keep the best solution found so far
      }
      if (!found) break; // proven: no solution of at most D moves exists
      best = path.slice(0, res2.len);
    }
  }
  void t;
  return { moves: best, nodes: budget.nodes };
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
// Fixed node budget for the whole set. Calibrated so the run finishes well
// inside the 60-second wall on one CPU (see the handover for measurements).
// The search is node-limited, not time-limited: on this machine the run
// takes about 12 s at this budget, leaving ample margin for a slower grader.
const TOTAL_NODE_BUDGET = 150000000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  tables();
  const ids = readdirSync(I).sort();
  let remaining = TOTAL_NODE_BUDGET;
  for (let k = 0; k < ids.length; k++) {
    const id = ids[k];
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const cubeBudget = Math.floor(remaining / (ids.length - k));
    const { moves, nodes } = solveCube(cube, cubeBudget);
    remaining -= nodes;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(
      join(O, id, 'solution.txt'),
      (moves === null ? [] : moves).map(moveName).join(' ') + '\n',
    );
  }
}

const isMain = process.argv[1] !== undefined &&
  (process.argv[1].endsWith('/main.ts') || process.argv[1].endsWith('\\main.ts'));
if (isMain) main();

export { tables, fromFacelets, toFacelets, solveCube, searchUpTo, searchTotal, compose, MOVES, moveName, encodeTwist, decodeTwist, encodeFlip, decodeFlip, encodeSlice, decodeSlice, encodePerm, decodePerm, SLICE_SOLVED, DIAG };
