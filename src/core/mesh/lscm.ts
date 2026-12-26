// Conformal unwrap (LSCM, Lévy et al. 2002): the mesh is cut at its seams (and at open, non-manifold and inconsistently
// oriented edges) into parts, and every part is flattened by minimising the deviation from a conformal map, with two pinned
// points. The linear system is solved directly (sparse LDL^T, see linalg/sparseLdl.ts). Pure and DOM-free.
//
// Unknowns are *corner classes*, not mesh vertices: the corners of one vertex that are joined across uncut edges form a class,
// so a seam splits its vertices along it. Every number that reaches the result is summed in a fixed order and uses only
// + - * / and sqrt (no Math.hypot), so reruns are bit-identical.
import { dissectionOrder, FactorTooBigError, Ldl, NotPositiveDefiniteError, type SymmetricMatrix } from '../linalg/sparseLdl';
import type { PolyMesh } from '../types';
import { triangulateFaceCorners } from './polymesh';

/** For tests: work done by `flattenPart` so far (summed). Reset it to compare. */
export const lscmWork = { triangles: 0, unknowns: 0, factorEntries: 0 };

/** Triangles with a doubled area below this (in units of the largest extent of their part) are left out. */
const MIN_AREA2 = 1e-12;
/** Weight of the umbrella regulariser against the mean diagonal. */
const REGULARISER = 1e-9;

/** One connected piece of the surface that is flattened on its own. */
export interface LscmPart {
  /** Mesh faces of the part, ascending. */
  readonly faces: readonly number[];
  /** `faceStart[k]` is where the corners of `faces[k]` begin in `cornerClass`; one more entry at the end. */
  readonly faceStart: Int32Array;
  /** The class of every corner, face after face. */
  readonly cornerClass: Int32Array;
  readonly classCount: number;
  /** The mesh vertex of every class. */
  readonly classVertex: Int32Array;
  /** The 3D position of every class (3 numbers each). */
  readonly positions: Float64Array;
  /** Triangles as triples of classes. */
  readonly triangles: Int32Array;
  /** The longest boundary loop (by 3D length) as classes; empty for a closed part. */
  readonly outerLoop: Int32Array;
  /** Boundary loops (0 = closed). */
  readonly loops: number;
  /** Handles (genus) of the part; 0 for a disc, a ring or any surface with holes only. */
  readonly handles: number;
}

export interface LscmProblems {
  /** Parts without a boundary, each by its first face. */
  closed: { part: number; face: number }[];
  /** Parts with handles. */
  handles: { part: number; face: number; count: number }[];
  /** Parts with more than one boundary loop but no handle (allowed). */
  holes: { part: number; face: number; count: number }[];
}

export interface LscmPartition {
  parts: LscmPart[];
  problems: LscmProblems;
  /** Edges that were cut because they are non-manifold (three or more faces) or run the same way in both faces. */
  cutEdges: number;
}

/** The faces cut into parts and checked: nothing in it refuses the unwrap any more (see `planLscm` in uv.ts). */
export interface LscmPlan {
  /** The faces that are flattened, ascending. */
  readonly faces: readonly number[];
  readonly parts: readonly LscmPart[];
  readonly cutEdges: number;
  /** What there is to say about the parts before flattening them (parts with holes). */
  readonly notes: readonly string[];
}

/** What flattening a plan found (see `solveLscm` in uv.ts); the expensive part of an unwrap. */
export interface LscmSolved {
  /** u and v of every class of every part, unpacked (in the scale of `flattenPart`); null for a part without any area. */
  readonly flats: readonly (Float64Array | null)[];
  /** Triangles left out for having no area. */
  readonly degenerate: number;
  /** Triangles that came out turned the other way round than their part. */
  readonly flipped: number;
  /** Parts in which triangles cover each other. */
  readonly overlapping: number;
}

/** The triangles of all parts of a plan. */
export function lscmTriangleCount(plan: LscmPlan): number {
  let sum = 0;
  for (const part of plan.parts) sum += part.triangles.length / 3;
  return sum;
}

/** Union-find over 0..n-1 where the lower root always wins, so the result does not depend on the order of the unions. */
class Dsu {
  readonly parent: Int32Array;
  constructor(n: number) {
    this.parent = Int32Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    const parent = this.parent;
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  union(a: number, b: number): void {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra === rb) return;
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
  }
}

const sqrt3 = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

/**
 * Cuts the given faces into parts. Two faces belong to one part if they share an edge that is not a seam, has exactly two
 * faces among `faces` (an edge to a face outside the set is open), and runs in opposite directions in them. The corners
 * of a vertex are joined into classes across such edges. Parts are ordered by their lowest face.
 * `faces` has to be ascending and free of duplicates.
 */
export function lscmParts(mesh: PolyMesh, faces: readonly number[]): LscmPartition {
  const vertexCount = mesh.positions.length / 3;
  const count = faces.length;
  const base = new Int32Array(count + 1);
  for (let k = 0; k < count; k++) base[k + 1] = base[k] + mesh.faces[faces[k]].length;
  const total = base[count];
  const key = (a: number, b: number): number => (a < b ? a * vertexCount + b : b * vertexCount + a);
  const seam = new Set<number>();
  for (const [a, b] of mesh.seams ?? []) seam.add(key(a, b));

  // Half-edges: face k, corner i is the edge from corner i to corner i + 1, numbered base[k] + i.
  const tail = new Int32Array(total);
  const faceOfHalf = new Int32Array(total);
  const first = new Map<number, number>();
  const second = new Int32Array(total).fill(-1);
  const uses = new Uint8Array(total);
  for (let k = 0; k < count; k++) {
    const face = mesh.faces[faces[k]];
    for (let i = 0; i < face.length; i++) {
      const [a, b] = [face[i], face[(i + 1) % face.length]];
      const h = base[k] + i;
      tail[h] = a;
      faceOfHalf[h] = k;
      if (a === b) continue; // a face that visits a vertex twice has no real edge here
      const e = key(a, b);
      const f = first.get(e);
      if (f === undefined) {
        first.set(e, h);
        uses[h] = 1;
      } else {
        if (uses[f] < 255) uses[f]++;
        if (second[f] < 0) second[f] = h;
      }
    }
  }

  const faceSet = new Dsu(count);
  const cornerSet = new Dsu(total);
  let cutEdges = 0;
  for (const [e, h1] of first) {
    if (seam.has(e)) continue;
    if (uses[h1] > 2) {
      cutEdges++;
      continue;
    }
    if (uses[h1] < 2) continue;
    const h2 = second[h1];
    if (tail[h1] === tail[h2]) {
      cutEdges++;
      continue;
    }
    const [k1, k2] = [faceOfHalf[h1], faceOfHalf[h2]];
    if (k1 === k2) continue;
    faceSet.union(k1, k2);
    // h1 runs a -> b and h2 runs b -> a: the corner at a (start of h1, end of h2) and the one at b are the same vertex.
    const [i1, i2] = [h1 - base[k1], h2 - base[k2]];
    cornerSet.union(h1, base[k2] + ((i2 + 1) % (base[k2 + 1] - base[k2])));
    cornerSet.union(base[k1] + ((i1 + 1) % (base[k1 + 1] - base[k1])), h2);
  }

  // Parts in the order of their lowest face.
  const partOfRoot = new Int32Array(count).fill(-1);
  const members: number[][] = [];
  for (let k = 0; k < count; k++) {
    const root = faceSet.find(k);
    if (partOfRoot[root] < 0) {
      partOfRoot[root] = members.length;
      members.push([]);
    }
    members[partOfRoot[root]].push(k);
  }

  const classOfRoot = new Int32Array(total).fill(-1);
  const problems: LscmProblems = { closed: [], handles: [], holes: [] };
  const parts: LscmPart[] = [];
  const p = mesh.positions;
  const corners: number[] = [];
  members.forEach((list, partIndex) => {
    const faceStart = new Int32Array(list.length + 1);
    list.forEach((k, n) => (faceStart[n + 1] = faceStart[n] + (base[k + 1] - base[k])));
    const cornerClass = new Int32Array(faceStart[list.length]);
    const classVertex: number[] = [];
    list.forEach((k, n) => {
      const face = mesh.faces[faces[k]];
      for (let i = 0; i < face.length; i++) {
        const root = cornerSet.find(base[k] + i);
        let c = classOfRoot[root];
        if (c < 0) {
          c = classVertex.length;
          classOfRoot[root] = c;
          classVertex.push(face[i]);
        }
        cornerClass[faceStart[n] + i] = c;
      }
    });
    const classCount = classVertex.length;
    const positions = new Float64Array(classCount * 3);
    classVertex.forEach((v, c) => positions.set([p[v * 3], p[v * 3 + 1], p[v * 3 + 2]], c * 3));

    const tris: number[] = [];
    list.forEach((k, n) => {
      corners.length = 0;
      triangulateFaceCorners(mesh, mesh.faces[faces[k]], corners);
      for (const i of corners) tris.push(cornerClass[faceStart[n] + i]);
    });

    const { loops, outer, edgeCount } = boundaryLoops(cornerClass, faceStart, list.length, classCount, positions);
    const euler = classCount - edgeCount + list.length;
    const genus = Math.max(0, Math.round((2 - euler - loops) / 2));
    const face = faces[list[0]];
    if (loops === 0) problems.closed.push({ part: partIndex, face });
    else if (genus > 0) problems.handles.push({ part: partIndex, face, count: genus });
    else if (loops > 1) problems.holes.push({ part: partIndex, face, count: loops - 1 });
    parts.push({
      faces: list.map((k) => faces[k]),
      faceStart,
      cornerClass,
      classCount,
      classVertex: Int32Array.from(classVertex),
      positions,
      triangles: Int32Array.from(tris),
      outerLoop: outer,
      loops,
      handles: genus,
    });
  });
  return { parts, problems, cutEdges };
}

/**
 * The boundary of a part by its corner classes: the class edges that have more faces on one side than on the other, walked
 * into loops. Where a class has several ways on (a pinch) the first unused one is taken. Also the number of distinct class
 * edges, for the Euler characteristic.
 */
function boundaryLoops(
  cornerClass: Int32Array,
  faceStart: Int32Array,
  faceCount: number,
  classCount: number,
  positions: Float64Array,
): { loops: number; outer: Int32Array; edgeCount: number } {
  const directed = new Map<number, number>();
  for (let n = 0; n < faceCount; n++) {
    const [from, to] = [faceStart[n], faceStart[n + 1]];
    for (let i = from; i < to; i++) {
      const [x, y] = [cornerClass[i], cornerClass[i + 1 < to ? i + 1 : from]];
      if (x === y) continue;
      const e = x * classCount + y;
      directed.set(e, (directed.get(e) ?? 0) + 1);
    }
  }
  let edgeCount = 0;
  const boundaryFrom: number[] = [];
  const boundaryTo: number[] = [];
  for (const [e, uses] of directed) {
    const [x, y] = [Math.floor(e / classCount), e % classCount];
    const back = directed.get(y * classCount + x) ?? 0;
    if (back === 0 || x < y) edgeCount++;
    if (uses > back) {
      boundaryFrom.push(x);
      boundaryTo.push(y);
    }
  }
  const count = boundaryFrom.length;
  if (count === 0) return { loops: 0, outer: new Int32Array(0), edgeCount };

  // Boundary edges leaving each class, as a CSR.
  const start = new Int32Array(classCount + 1);
  for (const x of boundaryFrom) start[x + 1]++;
  for (let c = 0; c < classCount; c++) start[c + 1] += start[c];
  const fill = Int32Array.from(start.subarray(0, classCount));
  const leaving = new Int32Array(count);
  for (let e = 0; e < count; e++) leaving[fill[boundaryFrom[e]]++] = e;
  const used = new Uint8Array(count);
  const next = Int32Array.from(start.subarray(0, classCount));
  const unused = (c: number): number => {
    while (next[c] < start[c + 1] && used[leaving[next[c]]]) next[c]++;
    return next[c] < start[c + 1] ? leaving[next[c]] : -1;
  };

  let loops = 0;
  let outer: number[] = [];
  let outerLength = -1;
  for (let e0 = 0; e0 < count; e0++) {
    if (used[e0]) continue;
    const loop = [boundaryFrom[e0]];
    let length = 0;
    let e = e0;
    for (;;) {
      used[e] = 1;
      const [a, b] = [boundaryFrom[e], boundaryTo[e]];
      length += sqrt3(positions[a * 3] - positions[b * 3], positions[a * 3 + 1] - positions[b * 3 + 1], positions[a * 3 + 2] - positions[b * 3 + 2]);
      if (b === loop[0]) break;
      loop.push(b);
      e = unused(b);
      if (e < 0) break;
    }
    loops++;
    if (length > outerLength) {
      outerLength = length;
      outer = loop;
    }
  }
  return { loops, outer: Int32Array.from(outer), edgeCount };
}

export interface LscmOptions {
  /** Called with the share (0..1) of the work done, now and then. */
  onProgress?: (share: number) => void;
  /** Called now and then; throw from it to stop. */
  shouldCancel?: () => unknown;
}

export interface LscmFlat {
  /** u and v of every class. */
  uv: Float64Array;
  /** Triangles left out for having no area. */
  degenerate: number;
  /** True if no triangle had an area: the UVs are zero and the caller has to project the part. */
  flat: boolean;
}

/**
 * Flattens one part. Needs a boundary (check `part.loops`). The two pins are the far ends of the outer loop, found by a double
 * sweep: p = the loop class farthest from the one with the smallest coordinate along the longest axis, q = the one farthest
 * from p. p goes to (0, 0) and q to (1, 0). The part is centred and scaled to a unit extent first, so the matrix entries are
 * of order one; the UVs are in that scale (`packCharts` sets the final size). Mirrored if they came out clockwise.
 */
export function flattenPart(part: LscmPart, options: LscmOptions = {}): LscmFlat {
  const { onProgress, shouldCancel } = options;
  const C = part.classCount;
  const triangles = part.triangles;
  const T = triangles.length / 3;
  const uv = new Float64Array(C * 2);
  const nothing = (degenerate: number): LscmFlat => ({ uv, degenerate, flat: true });
  if (C < 3 || T === 0 || part.outerLoop.length < 2) return nothing(T);

  // Centre and scale.
  const pos = part.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const centre = [0, 0, 0];
  for (let c = 0; c < C; c++) {
    for (let a = 0; a < 3; a++) {
      const x = pos[c * 3 + a];
      if (x < min[a]) min[a] = x;
      if (x > max[a]) max[a] = x;
      centre[a] += x;
    }
  }
  const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  if (!(extent > 0) || !Number.isFinite(extent)) return nothing(T);
  const q = new Float64Array(C * 3);
  for (let c = 0; c < C; c++) for (let a = 0; a < 3; a++) q[c * 3 + a] = (pos[c * 3 + a] - centre[a] / C) / extent;

  // Pins.
  const loop = part.outerLoop;
  const farthest = (from: number): number => {
    let best = -1;
    let bestDistance = -1;
    for (const c of loop) {
      if (c === from) continue;
      const [dx, dy, dz] = [q[c * 3] - q[from * 3], q[c * 3 + 1] - q[from * 3 + 1], q[c * 3 + 2] - q[from * 3 + 2]];
      const d = dx * dx + dy * dy + dz * dz;
      if (d > bestDistance || (d === bestDistance && c < best)) {
        bestDistance = d;
        best = c;
      }
    }
    return best;
  };
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const c of loop) {
    for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], q[c * 3 + a]);
      hi[a] = Math.max(hi[a], q[c * 3 + a]);
    }
  }
  let axis = 0;
  for (let a = 1; a < 3; a++) if (hi[a] - lo[a] > hi[axis] - lo[axis]) axis = a;
  let start = loop[0];
  for (const c of loop) {
    const [x, y] = [q[c * 3 + axis], q[start * 3 + axis]];
    if (x < y || (x === y && c < start)) start = c;
  }
  const pinA = farthest(start);
  const pinB = pinA < 0 ? -1 : farthest(pinA);
  if (pinA < 0 || pinB < 0) return nothing(T);

  // Free unknowns: two per class (u, v interleaved), without the pins.
  const freeIndex = new Int32Array(C).fill(-1);
  const freeClass: number[] = [];
  for (let c = 0; c < C; c++) {
    if (c === pinA || c === pinB) continue;
    freeIndex[c] = freeClass.length;
    freeClass.push(c);
  }
  const nf = freeClass.length;
  const m = nf * 2;

  // Class adjacency (sorted, without duplicates) over all triangles, also the degenerate ones.
  const degree = new Int32Array(C + 1);
  for (let t = 0; t < T * 3; t += 3) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [triangles[t + e], triangles[t + ((e + 1) % 3)]];
      if (a === b) continue;
      degree[a + 1]++;
      degree[b + 1]++;
    }
  }
  for (let c = 0; c < C; c++) degree[c + 1] += degree[c];
  const raw = new Int32Array(degree[C]);
  const at = Int32Array.from(degree.subarray(0, C));
  for (let t = 0; t < T * 3; t += 3) {
    for (let e = 0; e < 3; e++) {
      const [a, b] = [triangles[t + e], triangles[t + ((e + 1) % 3)]];
      if (a === b) continue;
      raw[at[a]++] = b;
      raw[at[b]++] = a;
    }
  }
  const adjStart = new Int32Array(C + 1);
  const adj: number[] = [];
  for (let c = 0; c < C; c++) {
    const list = raw.subarray(degree[c], degree[c + 1]).sort();
    for (let i = 0; i < list.length; i++) if (i === 0 || list[i] !== list[i - 1]) adj.push(list[i]);
    adjStart[c + 1] = adj.length;
  }
  // The same for the free neighbours of the free classes: the structure of the matrix.
  const freeStart = new Int32Array(nf + 1);
  const freeNeighbour: number[] = [];
  const selfPos = new Int32Array(nf);
  for (let fi = 0; fi < nf; fi++) {
    const c = freeClass[fi];
    for (let k = adjStart[c]; k < adjStart[c + 1]; k++) {
      if (freeIndex[adj[k]] < 0) continue;
      if (adj[k] < c) selfPos[fi]++;
      freeNeighbour.push(adj[k]);
    }
    freeStart[fi + 1] = freeNeighbour.length;
  }
  const rowStart = new Int32Array(m + 1);
  for (let fi = 0; fi < nf; fi++) {
    const length = 2 * (freeStart[fi + 1] - freeStart[fi]) + 1;
    rowStart[2 * fi + 1] = rowStart[2 * fi] + length;
    rowStart[2 * fi + 2] = rowStart[2 * fi + 1] + length;
  }
  const column = new Int32Array(rowStart[m]);
  const value = new Float64Array(rowStart[m]);
  const diagonal = new Float64Array(m);
  const rhs = new Float64Array(m);
  for (let fi = 0; fi < nf; fi++) {
    for (let r = 0; r < 2; r++) {
      let at = rowStart[2 * fi + r];
      const [s0, s1] = [freeStart[fi], freeStart[fi + 1]];
      // The neighbours in ascending order, with the other component of the class itself in its place.
      for (let s = s0; s < s1; s++) {
        if (s - s0 === selfPos[fi]) column[at++] = 2 * fi + 1 - r;
        const fy = freeIndex[freeNeighbour[s]];
        column[at++] = 2 * fy;
        column[at++] = 2 * fy + 1;
      }
      if (selfPos[fi] === s1 - s0) column[at++] = 2 * fi + 1 - r;
    }
  }
  onProgress?.(0.02);

  /** Adds `v` to the entry of the normal equations between component `ca` of class `a` and `cb` of class `b`. */
  const add = (a: number, ca: number, b: number, cb: number, v: number): void => {
    const fa = freeIndex[a];
    if (fa < 0) return;
    const row = 2 * fa + ca;
    if (freeIndex[b] < 0) {
      // A pinned class: its value is known, so the entry moves to the right-hand side. Only the u of pin B is not zero.
      if (b === pinB && cb === 0) rhs[row] -= v;
      return;
    }
    if (a === b) {
      if (ca === cb) diagonal[row] += v;
      else value[rowStart[row] + 2 * selfPos[fa]] += v;
      return;
    }
    let [from, to] = [freeStart[fa], freeStart[fa + 1] - 1];
    while (from < to) {
      const mid = (from + to) >> 1;
      if (freeNeighbour[mid] < b) from = mid + 1;
      else to = mid;
    }
    const k = from - freeStart[fa] + (b > a ? 1 : 0);
    value[rowStart[row] + (k < selfPos[fa] ? 2 * k : 2 * k - 1) + cb] += v;
  };

  // The energy: per triangle, in its own frame (corner 0 at the origin, corner 1 on the x axis), a complex row
  // sum_j W_j z_j / sqrt(2A) with W_j = (x_{j+2} - x_{j+1}) + i (y_{j+2} - y_{j+1}); its real and imaginary part are two rows.
  const coef = new Float64Array(12);
  const xs = new Float64Array(3);
  const ys = new Float64Array(3);
  let degenerate = 0;
  let used = 0;
  /** Classes that belong to a skipped triangle. */
  const touched = new Uint8Array(C);
  for (let t = 0; t < T * 3; t += 3) {
    if ((t & 0x3ff) === 0) shouldCancel?.();
    const [a, b, c] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    const [e1x, e1y, e1z] = [q[b * 3] - q[a * 3], q[b * 3 + 1] - q[a * 3 + 1], q[b * 3 + 2] - q[a * 3 + 2]];
    const [e2x, e2y, e2z] = [q[c * 3] - q[a * 3], q[c * 3 + 1] - q[a * 3 + 1], q[c * 3 + 2] - q[a * 3 + 2]];
    const l1 = sqrt3(e1x, e1y, e1z);
    const area2 = sqrt3(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    if (!(area2 > MIN_AREA2) || !(l1 > 0)) {
      degenerate++;
      touched[a] = touched[b] = touched[c] = 1;
      continue;
    }
    used++;
    xs[1] = l1;
    xs[2] = (e2x * e1x + e2y * e1y + e2z * e1z) / l1;
    ys[2] = area2 / l1;
    const s = 1 / Math.sqrt(area2);
    for (let j = 0; j < 3; j++) {
      const [k, l] = [(j + 1) % 3, (j + 2) % 3];
      const [wr, wi] = [(xs[l] - xs[k]) * s, (ys[l] - ys[k]) * s];
      coef[j * 4] = wr;
      coef[j * 4 + 1] = -wi;
      coef[j * 4 + 2] = wi;
      coef[j * 4 + 3] = wr;
    }
    for (let ia = 0; ia < 3; ia++) {
      for (let ib = 0; ib < 3; ib++) {
        for (let ca = 0; ca < 2; ca++) {
          for (let cb = 0; cb < 2; cb++) {
            add(triangles[t + ia], ca, triangles[t + ib], cb, coef[ia * 4 + ca] * coef[ib * 4 + cb] + coef[ia * 4 + 2 + ca] * coef[ib * 4 + 2 + cb]);
          }
        }
      }
    }
  }
  if (used === 0) return nothing(degenerate);

  // Only where triangles were skipped: a little umbrella Laplacian on the edges that touch a class of a skipped triangle keeps
  // the matrix positive definite there. Everywhere else the energy is exact (a regulariser everywhere bends large meshes).
  let sum = 0;
  for (let i = 0; i < m; i++) sum += diagonal[i];
  const eps = (REGULARISER * sum) / m;
  if (!(eps > 0)) return nothing(T);
  for (let fi = 0; fi < nf; fi++) {
    const c = freeClass[fi];
    if (adjStart[c] === adjStart[c + 1]) {
      diagonal[2 * fi] += 1;
      diagonal[2 * fi + 1] += 1;
      continue;
    }
    for (let k = adjStart[c]; k < adjStart[c + 1]; k++) {
      if (!touched[c] && !touched[adj[k]]) continue;
      diagonal[2 * fi] += eps;
      diagonal[2 * fi + 1] += eps;
      add(c, 0, adj[k], 0, -eps);
      add(c, 1, adj[k], 1, -eps);
    }
  }
  onProgress?.(0.1);

  const matrix: SymmetricMatrix = { rowStart, column, value, diagonal };
  const points = new Float64Array(m * 3);
  for (let i = 0; i < m; i++) {
    const c = freeClass[i >> 1];
    points[i * 3] = q[c * 3];
    points[i * 3 + 1] = q[c * 3 + 1];
    points[i * 3 + 2] = q[c * 3 + 2];
  }
  const order = dissectionOrder(matrix, points, shouldCancel);
  onProgress?.(0.2);
  let factor: Ldl;
  try {
    factor = Ldl.factor(matrix, order, shouldCancel, (share) => onProgress?.(0.2 + 0.7 * share));
  } catch (error) {
    if (error instanceof FactorTooBigError) {
      throw new Error(
        `The part with face ${part.faces[0]} is too large to flatten (${part.faces.length} faces; the factorisation would need ${error.entries} entries). Split it with more seams (mesh.mark_seam).`,
      );
    }
    if (error instanceof NotPositiveDefiniteError) {
      throw new Error(`The part with face ${part.faces[0]} could not be flattened (degenerate geometry). Check the mesh (mesh.check) or add seams.`);
    }
    throw error;
  }
  lscmWork.triangles += used;
  lscmWork.unknowns += m;
  lscmWork.factorEntries += factor.entries;

  const x = new Float64Array(m);
  factor.solve(rhs, x, new Float64Array(m));
  uv[pinB * 2] = 1;
  for (let fi = 0; fi < nf; fi++) {
    uv[freeClass[fi] * 2] = x[2 * fi];
    uv[freeClass[fi] * 2 + 1] = x[2 * fi + 1];
  }

  // Counter-clockwise like the faces: mirror u if the part came out the other way round.
  let signed = 0;
  for (let t = 0; t < T * 3; t += 3) {
    const [a, b, c] = [triangles[t] * 2, triangles[t + 1] * 2, triangles[t + 2] * 2];
    signed += (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[c] - uv[a]) * (uv[b + 1] - uv[a + 1]);
  }
  if (signed < 0) for (let c = 0; c < C; c++) uv[c * 2] = -uv[c * 2] + 0;
  onProgress?.(1);
  return { uv, degenerate, flat: false };
}
