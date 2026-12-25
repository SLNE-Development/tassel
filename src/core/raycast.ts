// Ray casting against the evaluated meshes of objects in world space. DOM-free.
import { Bvh } from '../bake/bvh';
import { triangulateFaceCorners } from './mesh/polymesh';
import { transformMatrix } from './modifiers/boolean';
import { evaluateObject } from './modifiers/evaluate';
import { instanceWorldTransform } from './instances/model';
import { applyMat, determinant } from './transformMath';
import type { DocState, PolyMesh, SceneObject, Transform, Vec3 } from './types';

interface Accel {
  /** Triangles, 9 numbers each, wound like their faces. */
  positions: Float64Array;
  triToFace: Uint32Array;
  bvh: Bvh;
}

// Evaluated meshes keep their identity while nothing changes, so many rays against the same scene build each BVH once.
// The trees are in the mesh's local space and serve every object and instance that shares the mesh.
const cache = new WeakMap<PolyMesh, Accel>();
// Flattened objects (see `raycast`) have a tree of their own in world space.
const flattened = new WeakMap<Transform, { mesh: PolyMesh; accel: Accel }>();

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

// Transforms keep their identity too: a ray against a thousand objects does not redo their matrices.
const placements = new WeakMap<Transform, { m: readonly number[]; inverse: number[] | null }>();

function placementOf(transform: Transform): { m: readonly number[]; inverse: number[] | null } {
  let placement = placements.get(transform);
  if (!placement) {
    const m = transformMatrix(transform);
    placements.set(transform, (placement = { m, inverse: invertAffine(m) }));
  }
  return placement;
}

/** The tree of a mesh whose points are taken through `m` first. */
function buildAccel(mesh: PolyMesh, m: readonly number[]): Accel {
  let count = 0;
  for (const face of mesh.faces) count += face.length - 2;
  const positions = new Float64Array(count * 9);
  const triToFace = new Uint32Array(count);
  const p = mesh.positions;
  const corners: number[] = [];
  let t = 0;
  mesh.faces.forEach((face, f) => {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    for (let c = 0; c < corners.length; c += 3) {
      for (let k = 0; k < 3; k++) {
        const v = face[corners[c + k]] * 3;
        positions.set(applyMat(m, p[v], p[v + 1], p[v + 2]), t * 9 + k * 3);
      }
      triToFace[t++] = f;
    }
  });
  return { positions, triToFace, bvh: new Bvh(positions) };
}

function accelOf(mesh: PolyMesh): Accel {
  let accel = cache.get(mesh);
  if (!accel) cache.set(mesh, (accel = buildAccel(mesh, IDENTITY)));
  return accel;
}

export interface RayHit {
  objectId: string;
  /** World-space hit point. */
  point: Vec3;
  /** Unit geometric normal of the hit face in world space, pointing to the face's front (outside). */
  normal: Vec3;
  /** Distance from the origin in meters. */
  distance: number;
  /** Index of the hit face in the object's evaluated mesh. */
  faceIndex: number;
  /** False if the ray hit the face from behind (from inside the object). */
  frontFacing: boolean;
  /** For an instance set: the instance that was hit. */
  instanceId?: string;
}

/**
 * The nearest intersection of the ray with the evaluated meshes of the given objects. `direction`
 * must be a unit vector. Hits are two-sided.
 */
export function raycast(state: DocState, ids: readonly string[], origin: Vec3, direction: Vec3, maxDistance = Infinity): RayHit | null {
  let best: RayHit | null = null;
  let limit = Math.min(maxDistance, 1e300);
  for (const id of ids) {
    const { mesh } = evaluateObject(state, id);
    if (mesh.faces.length === 0) continue;
    const object = state.objects[id];
    // Instance sets: the ray against every visible instance (core/instances).
    if (object.instances) {
      const hit = raycastInstances(object, mesh, origin, direction, limit);
      if (hit && (!best || hit.distance < limit)) {
        limit = hit.distance;
        best = { ...hit, objectId: id };
      }
      continue;
    }
    const { m, inverse } = placementOf(object.transform);
    let hit: Omit<RayHit, 'objectId'> | null;
    if (inverse) hit = castCopy(accelOf(mesh), m, inverse, origin, direction, limit);
    else {
      // Scaled to zero along an axis: there is no local space to take the ray into, but the flat shape can be hit.
      let flat = flattened.get(object.transform);
      if (flat?.mesh !== mesh) flattened.set(object.transform, (flat = { mesh, accel: buildAccel(mesh, m) }));
      hit = castCopy(flat.accel, IDENTITY, IDENTITY, origin, direction, limit);
    }
    // Of two hits at the same distance the first object wins.
    if (!hit || (best && hit.distance >= limit)) continue;
    limit = hit.distance;
    best = { ...hit, objectId: id };
  }
  return best;
}

/**
 * The nearest hit of the ray with one copy of a tree placed by `m` (`inverse`: its inverse), at most
 * `maxDistance` away. The tree only finds the triangle, in its own space; distance and normal come from
 * that triangle's corners in world space, so that copies which coincide agree to the last bit.
 */
function castCopy(
  accel: Accel,
  m: readonly number[],
  inverse: readonly number[],
  origin: Vec3,
  direction: Vec3,
  maxDistance: number,
): Omit<RayHit, 'objectId'> | null {
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  const o = applyMat(inverse, ox, oy, oz);
  // Directions take the linear part only; the ray parameter t stays the same in both spaces.
  const ex = inverse[0] * dx + inverse[1] * dy + inverse[2] * dz;
  const ey = inverse[4] * dx + inverse[5] * dy + inverse[6] * dz;
  const ez = inverse[8] * dx + inverse[9] * dy + inverse[10] * dz;
  // A hair beyond the limit: the exact distance is checked below.
  if (!accel.bvh.closest(o[0], o[1], o[2], ex, ey, ez, 0, maxDistance * (1 + 1e-9))) return null;
  const q = accel.positions;
  const k = accel.bvh.hitTriangle * 9;
  const [a, b, c] = [0, 3, 6].map((i) => applyMat(m, q[k + i], q[k + i + 1], q[k + i + 2]));
  // A mirroring transform turns the winding around: swap two corners, so the normal points to the front.
  const [v1, v2] = determinant(m) < 0 ? [c, b] : [b, c];
  const e1 = [v1[0] - a[0], v1[1] - a[1], v1[2] - a[2]];
  const e2 = [v2[0] - a[0], v2[1] - a[1], v2[2] - a[2]];
  const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  // Möller–Trumbore as in Bvh, without the inside tests: the tree has made them. Edge-on rays keep its t.
  const det = e1[0] * (dy * e2[2] - dz * e2[1]) + e1[1] * (dz * e2[0] - dx * e2[2]) + e1[2] * (dx * e2[1] - dy * e2[0]);
  const s = [ox - a[0], oy - a[1], oz - a[2]];
  const cross = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
  const t = det === 0 ? accel.bvh.hitT : Math.max(0, (e2[0] * cross[0] + e2[1] * cross[1] + e2[2] * cross[2]) * (1 / det));
  if (t > maxDistance) return null;
  const length = Math.hypot(n[0], n[1], n[2]) || 1;
  const normal: Vec3 = [n[0] / length + 0, n[1] / length + 0, n[2] / length + 0];
  return {
    point: [ox + dx * t, oy + dy * t, oz + dz * t],
    normal,
    distance: t,
    faceIndex: accel.triToFace[accel.bvh.hitTriangle],
    frontFacing: normal[0] * dx + normal[1] * dy + normal[2] * dz < 0,
  };
}

/**
 * Inverse of a 3x4 affine matrix (row-major), or null if singular. Only an exactly singular one is: small
 * scales have tiny determinants (1e-13 for 0.00005) and invert just as well.
 */
function invertAffine(m: readonly number[]): number[] | null {
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const r = 1 / det;
  if (!Number.isFinite(r)) return null;
  const inv = [
    (e * i - f * h) * r, (c * h - b * i) * r, (b * f - c * e) * r,
    (f * g - d * i) * r, (a * i - c * g) * r, (c * d - a * f) * r,
    (d * h - e * g) * r, (b * g - a * h) * r, (a * e - b * d) * r,
  ];
  return [
    inv[0], inv[1], inv[2], -(inv[0] * tx + inv[1] * ty + inv[2] * tz),
    inv[3], inv[4], inv[5], -(inv[3] * tx + inv[4] * ty + inv[5] * tz),
    inv[6], inv[7], inv[8], -(inv[6] * tx + inv[7] * ty + inv[8] * tz),
  ];
}

/** The nearest hit of the ray with the visible instances of an instance set (`objectId` left empty). */
function raycastInstances(set: SceneObject, mesh: PolyMesh, origin: Vec3, direction: Vec3, maxDistance: number): (RayHit & { instanceId: string }) | null {
  const accel = accelOf(mesh);
  let best: (RayHit & { instanceId: string }) | null = null;
  let limit = maxDistance;
  for (const item of set.instances?.items ?? []) {
    if (item.visible === false) continue;
    const m = transformMatrix(instanceWorldTransform(set, item));
    const inverse = invertAffine(m);
    if (!inverse) continue;
    const hit = castCopy(accel, m, inverse, origin, direction, limit);
    if (!hit || hit.distance >= limit) continue;
    limit = hit.distance;
    best = { ...hit, objectId: '', instanceId: item.id };
  }
  return best;
}
