// Automatic skin weights by heat diffusion, as Blender does it: for every bone the heat w that spreads over the surface
// from the vertices that bone is nearest to, with `(L + H) w = H p`. L is the cotangent Laplacian (per unit of vertex area),
// H the diagonal "heat source" c / d^2 from the distance d of a vertex to the nearest bone segment it can see, p is 1 where
// that bone is the nearest visible one. Solved with a Jacobi preconditioned conjugate gradient; all bones share the matrix.
// Islands that no bone sees get inverse-distance weights and are reported. Pure and DOM-free: it runs in a worker
// (src/app/autoWeightsWorker.ts), the tests call it directly.
import { Bvh } from '../../bake/bvh';
import { MAX_INFLUENCES } from '../mesh/attributes';
import type { MeshWeights, Vec3 } from '../types';
import { packInfluences } from './weights';

/** What the computation accepts: more would take too long to wait for (the target is 50,000 vertices with 100 bones in 15 s). */
export const AUTO_WEIGHTS_LIMITS = { vertices: 100_000, bones: 256 } as const;

/** The message of the error a cancelled computation throws. */
export const AUTO_WEIGHTS_CANCELLED = 'Automatic weights were cancelled';

export interface AutoWeightsBone {
  readonly id: string;
  /** Head and tail in armature space (rest pose). */
  readonly head: Vec3;
  readonly tail: Vec3;
}

export interface AutoWeightsInput {
  /** Vertex positions (x, y, z), in armature space, after the modifiers. */
  readonly positions: ArrayLike<number>;
  /** Triangle corners (3 vertex indices per triangle). */
  readonly triangles: ArrayLike<number>;
  /** The bones that deform, in the order of their numbers in the result. */
  readonly bones: readonly AutoWeightsBone[];
}

export interface AutoWeightsReport {
  /** Pieces of the mesh (connected surfaces) that no bone could see. They got inverse-distance weights. */
  readonly islands: number;
  /** Vertices in those pieces, and vertices not on any face. */
  readonly fallbackVertices: number;
  /** Vertices of seen pieces that no bone sees themselves: they took the nearest bone. */
  readonly hiddenVertices: number;
  /** Bones that moved at least one vertex. */
  readonly bonesUsed: number;
  /** Conjugate gradient iterations over all bones. */
  readonly iterations: number;
}

export interface AutoWeightsResult {
  /** `bones` = ids of the bones with influence, `vertices` as in `MeshWeights`: up to 4 per vertex, normalised, strongest first. */
  readonly weights: MeshWeights;
  readonly report: AutoWeightsReport;
}

export interface AutoWeightsOptions {
  /** Called with the share done (0..1) and what is going on. */
  onProgress?(fraction: number, phase: string): void;
  /** Polled now and then; true stops the computation, which throws `AUTO_WEIGHTS_CANCELLED`. */
  shouldCancel?(): boolean;
}

/** Strength of the heat sources: H = HEAT / d^2. */
const HEAT = 1;
/** Relative tolerance and iteration limit of the conjugate gradient. */
const TOLERANCE = 1e-5;
const MAX_ITERATIONS = 400;

function segmentDistance(px: number, py: number, pz: number, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const apx = px - a[0];
  const apy = py - a[1];
  const apz = pz - a[2];
  const length2 = abx * abx + aby * aby + abz * abz;
  const t = length2 > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / length2)) : 0;
  return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
}

/** The point of the segment `a`-`b` nearest to `p`. */
function nearestOnSegment(px: number, py: number, pz: number, a: Vec3, b: Vec3, out: Float64Array): void {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const length2 = abx * abx + aby * aby + abz * abz;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * abx + (py - a[1]) * aby + (pz - a[2]) * abz) / length2)) : 0;
  out[0] = a[0] + abx * t;
  out[1] = a[1] + aby * t;
  out[2] = a[2] + abz * t;
}

/** Throws the errors that say why a mesh or an armature cannot be handled. Called before anything is computed. */
export function checkAutoWeightsInput(vertexCount: number, boneCount: number, triangleCount: number): void {
  if (boneCount === 0) throw new Error('The armature has no deforming bones, so there is nothing to weigh the mesh to (armature.add_bones first)');
  if (boneCount > AUTO_WEIGHTS_LIMITS.bones) throw new Error(`Automatic weights handle up to ${AUTO_WEIGHTS_LIMITS.bones} deforming bones, the armature has ${boneCount}. Use skin.bind with "envelope" or mark helper bones as not deforming.`);
  if (vertexCount > AUTO_WEIGHTS_LIMITS.vertices) throw new Error(`Automatic weights handle up to ${AUTO_WEIGHTS_LIMITS.vertices} vertices, the mesh (after its modifiers) has ${vertexCount}. Use skin.bind with "envelope", or a lighter mesh.`);
  if (vertexCount === 0 || triangleCount === 0) throw new Error('The mesh has no faces, so there is nothing to weigh');
}

/** A sparse symmetric matrix `diag - W` with W >= 0 stored by rows. */
interface Laplacian {
  rowStart: Int32Array;
  column: Int32Array;
  /** The off-diagonal weights W (positive); the matrix entry is -W. */
  weight: Float64Array;
  /** Sum of the weights of each row. */
  degree: Float64Array;
  /** Lumped vertex area: a third of the area of every triangle around it. */
  area: Float64Array;
}

/** The cotangent Laplacian of the triangles (`m` vertices): negative cotangent sums are clamped to 0. */
function buildLaplacian(m: number, triangles: Int32Array, positions: Float64Array): Laplacian {
  const triangleCount = triangles.length / 3;
  const area = new Float64Array(m);
  const rowCount = new Int32Array(m + 1);
  // Directed entries (row, column, weight): three edges, both ways, per triangle.
  const rows = new Int32Array(triangleCount * 6);
  const columns = new Int32Array(triangleCount * 6);
  const values = new Float64Array(triangleCount * 6);
  let entries = 0;
  for (let t = 0; t < triangleCount; t++) {
    const corner = [triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2]];
    const p = corner.map((c) => [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]]);
    const cotan = [0, 0, 0];
    // The doubled area is |cross|; the cotangent of the angle at corner k is dot / |cross|.
    const e = (a: number, b: number) => [p[b][0] - p[a][0], p[b][1] - p[a][1], p[b][2] - p[a][2]];
    const u = e(0, 1);
    const v = e(0, 2);
    const cx = u[1] * v[2] - u[2] * v[1];
    const cy = u[2] * v[0] - u[0] * v[2];
    const cz = u[0] * v[1] - u[1] * v[0];
    const twice = Math.hypot(cx, cy, cz);
    if (!(twice > 1e-18)) continue;
    for (let k = 0; k < 3; k++) {
      const a = e(k, (k + 1) % 3);
      const b = e(k, (k + 2) % 3);
      cotan[k] = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / twice;
    }
    for (const c of corner) area[c] += twice / 6;
    for (let k = 0; k < 3; k++) {
      // The edge opposite corner k carries cot(k) / 2 at both of its ends.
      const a = corner[(k + 1) % 3];
      const b = corner[(k + 2) % 3];
      const w = cotan[k] / 2;
      rows[entries] = a;
      columns[entries] = b;
      values[entries++] = w;
      rows[entries] = b;
      columns[entries] = a;
      values[entries++] = w;
    }
  }
  for (let i = 0; i < entries; i++) rowCount[rows[i] + 1]++;
  for (let i = 0; i < m; i++) rowCount[i + 1] += rowCount[i];
  const fill = rowCount.slice(0, m);
  const sortedColumn = new Int32Array(entries);
  const sortedValue = new Float64Array(entries);
  for (let i = 0; i < entries; i++) {
    const at = fill[rows[i]]++;
    sortedColumn[at] = columns[i];
    sortedValue[at] = values[i];
  }
  // Within a row: sort by column and add up the entries of the same neighbour (two triangles share an edge).
  const rowStart = new Int32Array(m + 1);
  const column = new Int32Array(entries);
  const weight = new Float64Array(entries);
  const degree = new Float64Array(m);
  let out = 0;
  for (let r = 0; r < m; r++) {
    rowStart[r] = out;
    const from = rowCount[r];
    const to = rowCount[r + 1];
    for (let i = from + 1; i < to; i++) {
      const c = sortedColumn[i];
      const w = sortedValue[i];
      let j = i - 1;
      while (j >= from && sortedColumn[j] > c) {
        sortedColumn[j + 1] = sortedColumn[j];
        sortedValue[j + 1] = sortedValue[j];
        j--;
      }
      sortedColumn[j + 1] = c;
      sortedValue[j + 1] = w;
    }
    let i = from;
    while (i < to) {
      const c = sortedColumn[i];
      let w = 0;
      while (i < to && sortedColumn[i] === c) w += sortedValue[i++];
      // An obtuse triangle can make the sum negative: such an edge is left out, so the matrix stays positive definite.
      if (w > 0) {
        column[out] = c;
        weight[out++] = w;
        degree[r] += w;
      }
    }
  }
  rowStart[m] = out;
  return { rowStart, column: column.subarray(0, out), weight: weight.subarray(0, out), degree, area };
}

/** The result of a Jacobi preconditioned CG run on `(C + diag(h)) x = b`, `x` being updated from zero. */
function solve(
  lap: Laplacian,
  h: Float64Array,
  inverse: Float64Array,
  b: Float64Array,
  x: Float64Array,
  work: { r: Float64Array; z: Float64Array; p: Float64Array; q: Float64Array },
  shouldCancel: (() => boolean) | undefined,
): number {
  const m = x.length;
  const { r, z, p, q } = work;
  const { rowStart, column, weight, degree } = lap;
  x.fill(0);
  let bNorm = 0;
  for (let i = 0; i < m; i++) {
    r[i] = b[i];
    bNorm += b[i] * b[i];
  }
  if (bNorm === 0) return 0;
  let rz = 0;
  for (let i = 0; i < m; i++) {
    z[i] = inverse[i] * r[i];
    p[i] = z[i];
    rz += r[i] * z[i];
  }
  const target = TOLERANCE * TOLERANCE * bNorm;
  let iteration = 0;
  while (iteration < MAX_ITERATIONS) {
    let pq = 0;
    for (let i = 0; i < m; i++) {
      let sum = (degree[i] + h[i]) * p[i];
      for (let k = rowStart[i]; k < rowStart[i + 1]; k++) sum -= weight[k] * p[column[k]];
      q[i] = sum;
      pq += p[i] * sum;
    }
    if (!(pq > 0)) break;
    const alpha = rz / pq;
    let rr = 0;
    let rzNext = 0;
    for (let i = 0; i < m; i++) {
      x[i] += alpha * p[i];
      r[i] -= alpha * q[i];
      rr += r[i] * r[i];
      z[i] = inverse[i] * r[i];
      rzNext += r[i] * z[i];
    }
    iteration++;
    if (rr <= target) break;
    const beta = rzNext / rz;
    rz = rzNext;
    for (let i = 0; i < m; i++) p[i] = z[i] + beta * p[i];
    if ((iteration & 15) === 0 && shouldCancel?.()) throw new Error(AUTO_WEIGHTS_CANCELLED);
  }
  return iteration;
}

/**
 * Weights from heat diffusion. Vertices that are not on a face, and surfaces that no bone sees, get inverse-distance
 * weights (reported). Throws `AUTO_WEIGHTS_CANCELLED` when `shouldCancel` says so.
 */
export function computeAutoWeights(input: AutoWeightsInput, options: AutoWeightsOptions = {}): AutoWeightsResult {
  const { bones } = input;
  const n = input.positions.length / 3;
  checkAutoWeightsInput(n, bones.length, input.triangles.length / 3);
  const progress = (fraction: number, phase: string) => options.onProgress?.(Math.min(1, fraction), phase);
  const cancelled = () => {
    if (options.shouldCancel?.()) throw new Error(AUTO_WEIGHTS_CANCELLED);
  };
  progress(0, 'setup');
  const positions = Float64Array.from(input.positions);

  // Vertices at the same place are one: a surface split by hard edges must not tear when it moves.
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < n; v++) {
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], positions[v * 3 + a]);
      max[a] = Math.max(max[a], positions[v * 3 + a]);
    }
  }
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
  const quantum = diagonal * 1e-7;
  const rep = new Int32Array(n);
  const seen = new Map<string, number>();
  for (let v = 0; v < n; v++) {
    const key = `${Math.round(positions[v * 3] / quantum)},${Math.round(positions[v * 3 + 1] / quantum)},${Math.round(positions[v * 3 + 2] / quantum)}`;
    const known = seen.get(key);
    if (known === undefined) {
      seen.set(key, v);
      rep[v] = v;
    } else rep[v] = known;
  }
  seen.clear();

  // The compact numbering of the representatives that lie on a usable triangle.
  const compact = new Int32Array(n).fill(-1);
  const triangleSoup: number[] = [];
  const kept: number[] = [];
  let m = 0;
  for (let t = 0; t + 2 < input.triangles.length; t += 3) {
    const a = rep[input.triangles[t]];
    const b = rep[input.triangles[t + 1]];
    const c = rep[input.triangles[t + 2]];
    if (a === b || b === c || a === c) continue;
    for (const v of [a, b, c]) {
      if (compact[v] === -1) compact[v] = m++;
    }
    kept.push(compact[a], compact[b], compact[c]);
    for (const v of [a, b, c]) triangleSoup.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
  }
  if (kept.length === 0) throw new Error('The mesh has no faces with an area, so there is nothing to weigh');
  const triangles = Int32Array.from(kept);
  const point = new Float64Array(m * 3);
  for (let v = 0; v < n; v++) {
    if (compact[v] >= 0) point.set(positions.subarray(v * 3, v * 3 + 3), compact[v] * 3);
  }

  // Pieces of the surface (union-find over the triangle edges).
  const parent = new Int32Array(m);
  for (let i = 0; i < m; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let t = 0; t < triangles.length; t += 3) {
    const a = find(triangles[t]);
    for (let k = 1; k < 3; k++) {
      const b = find(triangles[t + k]);
      if (a !== b) parent[b] = a;
    }
  }

  const lap = buildLaplacian(m, triangles, point);
  cancelled();
  progress(0.03, 'visibility');

  // The nearest visible bone of every vertex. Bones are tried from the nearest outwards until one is visible.
  const bvh = new Bvh(triangleSoup);
  const count = bones.length;
  const nearest = new Int32Array(m);
  const distance = new Float64Array(m);
  const visible = new Uint8Array(m);
  /** Per vertex: other visible bones that are as near as `nearest` (usually none). */
  const ties: (number[] | undefined)[] = new Array<number[] | undefined>(m);
  const eps = diagonal * 1e-5;
  const target = new Float64Array(3);
  const dist = new Float64Array(count);
  const order = new Int32Array(count);
  for (let i = 0; i < m; i++) {
    if ((i & 1023) === 0) {
      cancelled();
      progress(0.03 + 0.17 * (i / m), 'visibility');
    }
    const px = point[i * 3];
    const py = point[i * 3 + 1];
    const pz = point[i * 3 + 2];
    let best = 0;
    for (let j = 0; j < count; j++) {
      dist[j] = segmentDistance(px, py, pz, bones[j].head, bones[j].tail);
      if (dist[j] < dist[best]) best = j;
    }
    const sees = (j: number): boolean => {
      nearestOnSegment(px, py, pz, bones[j].head, bones[j].tail, target);
      const dx = target[0] - px;
      const dy = target[1] - py;
      const dz = target[2] - pz;
      const length = Math.hypot(dx, dy, dz);
      if (length <= 2 * eps) return true;
      return !bvh.occluded(px, py, pz, dx, dy, dz, eps / length, 1 - 1e-6);
    };
    nearest[i] = best;
    distance[i] = dist[best];
    if (sees(best)) visible[i] = 1;
    else {
      // Hidden from the nearest bone: the others, nearest first.
      for (let j = 0; j < count; j++) order[j] = j;
      order.sort((a, b) => dist[a] - dist[b]);
      for (let k = 1; k < count; k++) {
        const j = order[k];
        if (sees(j)) {
          nearest[i] = j;
          distance[i] = dist[j];
          visible[i] = 1;
          break;
        }
      }
    }
    if (!visible[i]) continue;
    // Bones just as near (the joint between two bones): the vertex is theirs together, so neither side wins by the order of the list.
    const reach = distance[i] * (1 + 1e-6) + diagonal * 1e-12;
    for (let j = 0; j < count; j++) {
      if (j !== nearest[i] && dist[j] <= reach && sees(j)) (ties[i] ??= []).push(j);
    }
  }

  // A piece is seen when any of its vertices sees a bone.
  const pieceSeen = new Uint8Array(m);
  for (let i = 0; i < m; i++) if (visible[i]) pieceSeen[find(i)] = 1;
  const active = new Uint8Array(m);
  let hiddenVertices = 0;
  for (let i = 0; i < m; i++) {
    if (pieceSeen[find(i)]) {
      active[i] = 1;
      if (!visible[i]) hiddenVertices++;
    }
  }

  // The system: H only where the piece is seen, so a piece nobody sees stays at zero.
  const h = new Float64Array(m);
  const dMin = diagonal * 1e-4;
  const inverse = new Float64Array(m);
  const heat = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    if (!active[i]) continue;
    const d = Math.max(distance[i], dMin);
    h[i] = (HEAT / (d * d)) * lap.area[i];
    heat[i] = h[i];
  }
  for (let i = 0; i < m; i++) {
    const diag = lap.degree[i] + h[i];
    inverse[i] = diag > 0 ? 1 / diag : 0;
  }

  // The vertices of every bone.
  const owned: number[][] = Array.from({ length: count }, () => []);
  const share = new Float64Array(m).fill(1);
  for (let i = 0; i < m; i++) {
    if (!active[i]) continue;
    owned[nearest[i]].push(i);
    const tied = ties[i];
    if (!tied) continue;
    share[i] = 1 / (tied.length + 1);
    for (const j of tied) owned[j].push(i);
  }
  const solves = owned.filter((list) => list.length > 0).length;

  const topBone = new Int16Array(m * MAX_INFLUENCES).fill(-1);
  const topWeight = new Float64Array(m * MAX_INFLUENCES);
  const work = { r: new Float64Array(m), z: new Float64Array(m), p: new Float64Array(m), q: new Float64Array(m) };
  const rhs = new Float64Array(m);
  const x = new Float64Array(m);
  let iterations = 0;
  let solved = 0;
  const used = new Set<number>();
  for (let j = 0; j < count; j++) {
    const list = owned[j];
    if (list.length === 0) continue;
    cancelled();
    progress(0.2 + 0.78 * (solved / solves), 'diffusion');
    rhs.fill(0);
    for (const i of list) rhs[i] = heat[i] * share[i];
    iterations += solve(lap, h, inverse, rhs, x, work, options.shouldCancel);
    solved++;
    used.add(j);
    for (let i = 0; i < m; i++) {
      const value = x[i];
      if (!(value > 1e-6)) continue;
      // Insert into the four strongest of this vertex.
      const base = i * MAX_INFLUENCES;
      let slot = -1;
      for (let k = 0; k < MAX_INFLUENCES; k++) {
        if (topBone[base + k] === -1) {
          slot = k;
          break;
        }
        if (slot === -1 || topWeight[base + k] < topWeight[base + slot]) slot = k;
      }
      if (topBone[base + slot] === -1 || value > topWeight[base + slot]) {
        topBone[base + slot] = j;
        topWeight[base + slot] = value;
      }
    }
  }

  progress(0.98, 'finish');
  // Back to the vertices of the mesh. Vertices of unseen pieces and loose ones: inverse distance.
  const slotOf = new Map<number, number>();
  const boneIds: string[] = [];
  const slot = (j: number) => {
    let s = slotOf.get(j);
    if (s === undefined) {
      s = boneIds.push(bones[j].id) - 1;
      slotOf.set(j, s);
    }
    return s;
  };
  const vertices: number[][] = new Array<number[]>(n);
  let fallbackVertices = 0;
  const fallbackPieces = new Set<number>();
  const inverseDistance = (px: number, py: number, pz: number): number[] => {
    const pairs: [number, number][] = [];
    const near: [number, number][] = [];
    for (let j = 0; j < count; j++) near.push([j, segmentDistance(px, py, pz, bones[j].head, bones[j].tail)]);
    near.sort((a, b) => a[1] - b[1]);
    const soft = Math.max(near[0][1] * 1e-3, diagonal * 1e-9);
    for (const [j, d] of near.slice(0, MAX_INFLUENCES)) pairs.push([slot(j), 1 / (d + soft)]);
    return packInfluences(pairs);
  };
  for (let v = 0; v < n; v++) {
    const i = compact[rep[v]];
    if (i >= 0 && active[i]) {
      const base = i * MAX_INFLUENCES;
      const pairs: [number, number][] = [];
      for (let k = 0; k < MAX_INFLUENCES; k++) if (topBone[base + k] >= 0) pairs.push([slot(topBone[base + k]), topWeight[base + k]]);
      // Nothing came out (numerically): the bone it is nearest to.
      vertices[v] = pairs.length > 0 ? packInfluences(pairs) : [slot(nearest[i]), 1];
    } else {
      fallbackVertices++;
      fallbackPieces.add(i >= 0 ? find(i) : -1 - v);
      vertices[v] = inverseDistance(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    }
  }
  progress(1, 'done');
  return {
    weights: { bones: boneIds, vertices },
    report: { islands: fallbackPieces.size, fallbackVertices, hiddenVertices, bonesUsed: used.size, iterations },
  };
}
