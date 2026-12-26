// The one place that decides which normals a mesh gets. The viewport, the path tracer, the exporters and the
// bake all go through `triangulate` / `cornerNormals` with the same `NormalShading`, so they always agree.
import type { PolyMesh, Vec3 } from '../types';
import { edgeKey } from './topology';

/** How an object is shaded: flat, or smooth with an optional crease angle and area-times-angle weighting. */
export interface NormalShading {
  readonly smooth: boolean;
  /** Smooth only: faces that meet at a sharper angle (degrees, 0..180) get their own normal. */
  readonly autoSmooth?: number;
  /** Smooth only: weight each face by area times corner angle instead of by area. */
  readonly weightedNormals?: boolean;
}

/** Newell vector of a face: its direction is the face normal, its length twice the face area. */
export function newell(p: readonly number[], face: readonly number[]): Vec3 {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < face.length; i++) {
    const a = face[i] * 3;
    const b = face[(i + 1) % face.length] * 3;
    nx += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
    ny += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
    nz += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
  }
  return [nx, ny, nz];
}

/**
 * The canonical shading of an object (or asset, or import): flat drops the angle and the weighting, which
 * do nothing there, and `weightedNormals: false` is the same as none.
 */
export function shadingOf(o: { readonly smooth: boolean; readonly autoSmooth?: number; readonly weightedNormals?: boolean }): NormalShading {
  if (!o.smooth) return { smooth: false };
  return { smooth: true, ...(o.autoSmooth !== undefined ? { autoSmooth: o.autoSmooth } : {}), ...(o.weightedNormals ? { weightedNormals: true } : {}) };
}

/** The two optional fields of an object, an asset or an imported object that carry the shading beyond `smooth`. */
export interface ShadingFields {
  autoSmooth?: number;
  weightedNormals?: true;
}

/**
 * The fields of `o` that are set, as a spreadable object: an angle outside 0..180 is clamped (a file is not
 * refused for it), a missing or non-finite one and `weightedNormals: false` are left out.
 */
export function shadingFields(o: { readonly autoSmooth?: number; readonly weightedNormals?: boolean }): ShadingFields {
  const angle = o.autoSmooth;
  return {
    ...(angle !== undefined && Number.isFinite(angle) ? { autoSmooth: Math.min(180, Math.max(0, angle)) } : {}),
    ...(o.weightedNormals ? { weightedNormals: true as const } : {}),
  };
}

/** `o` without its shading fields: spread `shadingFields(...)` after it to set them. */
export function withoutShadingFields<T extends object>(o: T): Omit<T, 'autoSmooth' | 'weightedNormals'> {
  const { autoSmooth: _angle, weightedNormals: _weighted, ...rest } = o as T & ShadingFields;
  return rest;
}

/** `triangulate` and friends also take a plain boolean for "smooth or flat". */
export function asShading(shading: boolean | NormalShading): NormalShading {
  return shadingOf(typeof shading === 'boolean' ? { smooth: shading } : shading);
}

/** The cache key of a shading: 'f', 's', 's:a30', 's:w' or 's:a30:w'. The only key any cache uses. */
export function shadingKey(shading: NormalShading): string {
  const s = shadingOf(shading);
  if (!s.smooth) return 'f';
  return `s${s.autoSmooth !== undefined ? `:a${s.autoSmooth}` : ''}${s.weightedNormals ? ':w' : ''}`;
}

/**
 * Whether the mesh needs `cornerNormals`: smooth, and either an angle, weighting or marked sharp edges.
 * Everything else takes the old per-vertex path, which stays bit-identical to what files made before
 * these fields existed produced.
 */
export function needsCornerNormals(mesh: PolyMesh, shading: NormalShading): boolean {
  return shading.smooth && (shading.autoSmooth !== undefined || shading.weightedNormals === true || (mesh.sharp?.length ?? 0) > 0);
}

/** Unit vertex normals, area weighted: the old smooth path (one normal per vertex, no sharp edges, no angle). */
export function vertexNormals(mesh: PolyMesh): Float64Array {
  const normals = new Float64Array(mesh.positions.length);
  for (const face of mesh.faces) {
    // The Newell vector's length is twice the face area, so summing it weights by area.
    const n = newell(mesh.positions, face);
    for (const v of face) {
      normals[v * 3] += n[0];
      normals[v * 3 + 1] += n[1];
      normals[v * 3 + 2] += n[2];
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return normals;
}

export interface CornerNormals {
  /** xyz per group. */
  readonly normals: Float64Array;
  /** The group of every face corner, face-major: corner `i` of face `f` is `corner[offset(f) + i]`. */
  readonly corner: Int32Array;
}

/** A face this small has no direction; it never splits a normal off its neighbours. */
const DEGENERATE = 1e-12;
const ANGLE_EPS = 1e-12;

/**
 * Smooth normals per corner group. Two corners of one vertex share a group when their faces are joined across
 * an edge that is not marked sharp, is used by exactly two faces wound oppositely and (with `autoSmooth`) is
 * not sharper than the angle. A group's normal is the normalised sum of its faces' Newell vectors, each times
 * the corner angle with `weightedNormals`.
 *
 * Unlike the old per-vertex path this treats a vertex shared by faces that are not connected through edges
 * (a bow-tie) or by more than two faces on an edge (a fin) as several groups; that is why the old path is kept
 * for meshes without marks, angle and weighting (see `needsCornerNormals`). With `autoSmooth: 180` the result
 * equals the old path except at such vertices.
 *
 * Not for flat shading: that is one normal per face and needs no groups.
 */
export function cornerNormals(mesh: PolyMesh, shading: NormalShading): CornerNormals {
  const { faces, positions: p } = mesh;
  const offset = new Int32Array(faces.length + 1);
  faces.forEach((f, i) => (offset[i + 1] = offset[i] + f.length));
  const total = offset[faces.length];

  const raw: Vec3[] = faces.map((f) => newell(p, f));
  const length = raw.map((n) => Math.hypot(n[0], n[1], n[2]));
  const unit: Vec3[] = raw.map((n, i) => (length[i] < DEGENERATE ? [0, 0, 0] : [n[0] / length[i], n[1] / length[i], n[2] / length[i]]));

  const parent = new Int32Array(total);
  for (let i = 0; i < total; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  // Uses of every edge: [face, corner index of the edge's start].
  const uses = new Map<string, number[]>();
  faces.forEach((face, f) => {
    for (let i = 0; i < face.length; i++) {
      const key = edgeKey(face[i], face[(i + 1) % face.length]);
      const list = uses.get(key);
      if (list) list.push(f, i);
      else uses.set(key, [f, i]);
    }
  });
  const sharp = new Set<string>();
  for (const [a, b] of mesh.sharp ?? []) sharp.add(edgeKey(a, b));
  const limit = shading.autoSmooth !== undefined ? Math.cos((shading.autoSmooth * Math.PI) / 180) - ANGLE_EPS : -Infinity;

  for (const [key, list] of uses) {
    if (list.length !== 4 || sharp.has(key)) continue;
    const [fa, ia, fb, ib] = list;
    if (fa === fb) continue;
    const A = faces[fa];
    const B = faces[fb];
    const a = A[ia];
    const b = A[(ia + 1) % A.length];
    // Wound oppositely: B runs b -> a.
    if (B[ib] !== b || B[(ib + 1) % B.length] !== a) continue;
    const degenerate = length[fa] < DEGENERATE || length[fb] < DEGENERATE;
    if (!degenerate) {
      const d = unit[fa][0] * unit[fb][0] + unit[fa][1] * unit[fb][1] + unit[fa][2] * unit[fb][2];
      if (d < limit) continue;
    }
    union(offset[fa] + ia, offset[fb] + ((ib + 1) % B.length)); // the corners at a
    union(offset[fa] + ((ia + 1) % A.length), offset[fb] + ib); // the corners at b
  }

  // Number the groups in order of their first corner.
  const corner = new Int32Array(total);
  const groupOfRoot = new Int32Array(total).fill(-1);
  let groups = 0;
  for (let i = 0; i < total; i++) {
    const root = find(i);
    if (groupOfRoot[root] === -1) groupOfRoot[root] = groups++;
    corner[i] = groupOfRoot[root];
  }

  const normals = new Float64Array(groups * 3);
  const magnitude = new Float64Array(groups);
  const firstFace = new Int32Array(groups).fill(-1);
  faces.forEach((face, f) => {
    const n = raw[f];
    for (let i = 0; i < face.length; i++) {
      const g = corner[offset[f] + i];
      // The first face with a direction, for the fallback below (any face if the group has none).
      if (firstFace[g] === -1 || (length[firstFace[g]] < DEGENERATE && length[f] >= DEGENERATE)) firstFace[g] = f;
      const w = shading.weightedNormals ? cornerAngle(p, face, i, unit[f]) : 1;
      normals[g * 3] += w * n[0];
      normals[g * 3 + 1] += w * n[1];
      normals[g * 3 + 2] += w * n[2];
      magnitude[g] += w * length[f];
    }
  });
  for (let g = 0; g < groups; g++) {
    const len = Math.hypot(normals[g * 3], normals[g * 3 + 1], normals[g * 3 + 2]);
    if (len > 1e-9 * magnitude[g] && len > 0) {
      normals[g * 3] /= len;
      normals[g * 3 + 1] /= len;
      normals[g * 3 + 2] /= len;
    } else {
      // The faces cancel out: take the direction of the group's first non-degenerate face.
      const n = unit[firstFace[g]];
      normals[g * 3] = n[0];
      normals[g * 3 + 1] = n[1];
      normals[g * 3 + 2] = n[2];
    }
  }
  return { normals, corner };
}

/** The interior angle of `face` at corner `i`, 0..2pi (a reflex corner of a concave n-gon is more than pi). */
function cornerAngle(p: readonly number[], face: readonly number[], i: number, n: Vec3): number {
  const v = face[i] * 3;
  const next = face[(i + 1) % face.length] * 3;
  const prev = face[(i + face.length - 1) % face.length] * 3;
  const ax = p[next] - p[v];
  const ay = p[next + 1] - p[v + 1];
  const az = p[next + 2] - p[v + 2];
  const bx = p[prev] - p[v];
  const by = p[prev + 1] - p[v + 1];
  const bz = p[prev + 2] - p[v + 2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  // The true angle between the two edges (also on a non-planar n-gon); the sign of the cross product against the
  // face normal tells a reflex corner, which counts as the rest of the turn.
  const angle = Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz);
  return cx * n[0] + cy * n[1] + cz * n[2] < 0 ? 2 * Math.PI - angle : angle;
}
