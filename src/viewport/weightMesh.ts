// What the weight brush needs to know about the triangles the viewport draws: which vertex each corner of the triangle soup
// belongs to (to colour them), and how a point on the POSED mesh maps back to the REST mesh (to know where the brush is).
import { triangulateFace } from '../core/mesh/polymesh';
import type { PolyMesh, Vec3 } from '../core/types';

interface Corners {
  /** Vertex index of every corner of the triangle soup `triangulate` makes of the mesh (3 per triangle). */
  readonly vertexOf: Uint32Array;
  /** The corners of vertex v are `corners[start[v]..start[v + 1]]`. */
  readonly start: Uint32Array;
  readonly corners: Uint32Array;
  /** First triangle of each face (and the total as the last entry). */
  readonly faceStart: Uint32Array;
}

const cache = new WeakMap<PolyMesh, Corners>();

/** The corner tables of a mesh, in the order of `triangulate` (the solid of the viewport). */
export function cornersOf(mesh: PolyMesh): Corners {
  const known = cache.get(mesh);
  if (known) return known;
  const faceStart = new Uint32Array(mesh.faces.length + 1);
  const indices: number[] = [];
  mesh.faces.forEach((face, f) => {
    triangulateFace(mesh, face, indices);
    faceStart[f + 1] = indices.length / 3;
  });
  const vertexOf = Uint32Array.from(indices);
  const count = mesh.positions.length / 3;
  const start = new Uint32Array(count + 1);
  for (const v of vertexOf) start[v + 1]++;
  for (let v = 0; v < count; v++) start[v + 1] += start[v];
  const fill = start.slice(0, count);
  const corners = new Uint32Array(vertexOf.length);
  vertexOf.forEach((v, corner) => {
    corners[fill[v]++] = corner;
  });
  const made = { vertexOf, start, corners, faceStart };
  cache.set(mesh, made);
  return made;
}

export interface RestHit {
  /** The point on the rest mesh, in its local space. */
  point: Vec3;
  /** The three vertices of the triangle and the barycentric weights of the hit in it. */
  vertices: readonly [number, number, number];
  bary: Vec3;
}

/**
 * Where triangle `triangle` of the posed mesh was hit, at `local` (the hit in the mesh's local space), as a point of the
 * rest mesh: the posed triangle has the same vertices as the rest one, so the barycentric coordinates of the hit carry
 * over. Null for a triangle that does not exist.
 */
export function restHit(posed: PolyMesh, rest: PolyMesh, triangle: number, local: Vec3): RestHit | null {
  const { faceStart } = cornersOf(posed);
  if (triangle < 0 || triangle >= faceStart[faceStart.length - 1]) return null;
  // The face of the triangle: the last whose first triangle is not after it.
  let [lo, hi] = [0, posed.faces.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (faceStart[mid] <= triangle) lo = mid;
    else hi = mid - 1;
  }
  const out: number[] = [];
  triangulateFace(posed, posed.faces[lo], out);
  const k = (triangle - faceStart[lo]) * 3;
  const vertices: [number, number, number] = [out[k], out[k + 1], out[k + 2]];
  const at = (mesh: PolyMesh, v: number): Vec3 => [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
  const [a, b, c] = vertices.map((v) => at(posed, v));
  const bary = barycentric(local, a, b, c);
  const [ra, rb, rc] = vertices.map((v) => at(rest, v));
  const point: Vec3 = [
    bary[0] * ra[0] + bary[1] * rb[0] + bary[2] * rc[0],
    bary[0] * ra[1] + bary[1] * rb[1] + bary[2] * rc[1],
    bary[0] * ra[2] + bary[1] * rb[2] + bary[2] * rc[2],
  ];
  return { point, vertices, bary };
}

/** Barycentric coordinates of the point nearest to `p` in the plane of the triangle, kept inside it and adding up to 1. */
export function barycentric(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const v0: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v1: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const v2: Vec3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
  const d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2];
  const d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
  const d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2];
  const d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2];
  const denominator = d00 * d11 - d01 * d01;
  // A triangle without area: the first vertex.
  if (Math.abs(denominator) < 1e-30) return [1, 0, 0];
  const v = (d11 * d20 - d01 * d21) / denominator;
  const w = (d00 * d21 - d01 * d20) / denominator;
  const clamped: Vec3 = [Math.max(0, 1 - v - w), Math.max(0, v), Math.max(0, w)];
  const total = clamped[0] + clamped[1] + clamped[2];
  return [clamped[0] / total, clamped[1] / total, clamped[2] / total];
}

/** The colour of a weight: blue at 0 through cyan, green and yellow to red at 1 (the legend of the panel shows the same). */
export function weightColor(weight: number, out: Float32Array | number[], at = 0): void {
  const t = Math.min(1, Math.max(0, weight));
  // Four steps: blue to cyan, to green, to yellow, to red.
  const h = t * 4;
  const x = h % 1;
  const [r, g, b] = h < 1 ? [0, x, 1] : h < 2 ? [0, 1, 1 - x] : h < 3 ? [x, 1, 0] : h < 4 ? [1, 1 - x, 0] : [1, 0, 0];
  out[at] = r;
  out[at + 1] = g;
  out[at + 2] = b;
}

/** The legend's gradient as a CSS value, the same colours as `weightColor`. */
export const WEIGHT_GRADIENT = 'linear-gradient(to right, rgb(0 0 255), rgb(0 255 255), rgb(0 255 0), rgb(255 255 0), rgb(255 0 0))';
