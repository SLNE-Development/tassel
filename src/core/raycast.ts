// Ray casting against the evaluated meshes of objects in world space. DOM-free.
import { Bvh } from '../bake/bvh';
import { triangulateFaceCorners } from './mesh/polymesh';
import { transformMatrix } from './modifiers/boolean';
import { evaluateObject } from './modifiers/evaluate';
import { instanceWorldTransform } from './instances/model';
import { applyMat, determinant } from './transformMath';
import type { DocState, PolyMesh, SceneObject, Transform, Vec3 } from './types';

interface Accel {
  transform: Transform;
  /** World-space triangles, 9 numbers each, counter-clockwise seen from the front (also under a mirroring transform). */
  positions: Float64Array;
  triToFace: Uint32Array;
  bvh: Bvh;
}

// Evaluated meshes keep their identity while nothing changes, so many rays against the same scene build each BVH once.
const cache = new WeakMap<PolyMesh, Accel>();

function accelOf(mesh: PolyMesh, transform: Transform): Accel {
  const hit = cache.get(mesh);
  if (hit && hit.transform === transform) return hit;
  let count = 0;
  for (const face of mesh.faces) count += face.length - 2;
  const positions = new Float64Array(count * 9);
  const triToFace = new Uint32Array(count);
  const m = transformMatrix(transform);
  const mirrored = determinant(m) < 0;
  const p = mesh.positions;
  const corners: number[] = [];
  let t = 0;
  mesh.faces.forEach((face, f) => {
    corners.length = 0;
    triangulateFaceCorners(mesh, face, corners);
    for (let c = 0; c < corners.length; c += 3) {
      for (let k = 0; k < 3; k++) {
        // A mirroring transform turns the winding around: swap corners 1 and 2.
        const v = face[corners[c + (mirrored && k > 0 ? 3 - k : k)]] * 3;
        for (let r = 0; r < 3; r++) {
          positions[t * 9 + k * 3 + r] = m[r * 4] * p[v] + m[r * 4 + 1] * p[v + 1] + m[r * 4 + 2] * p[v + 2] + m[r * 4 + 3];
        }
      }
      triToFace[t++] = f;
    }
  });
  const accel = { transform, positions, triToFace, bvh: new Bvh(positions) };
  cache.set(mesh, accel);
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
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = direction;
  for (const id of ids) {
    const { mesh } = evaluateObject(state, id);
    if (mesh.faces.length === 0) continue;
    // Instance sets: the ray against every visible instance (core/instances).
    const set = state.objects[id].instances;
    if (set) {
      const hit = raycastInstances(state.objects[id], mesh, origin, direction, limit);
      if (hit && (!best || hit.distance < limit)) {
        limit = hit.distance;
        best = { ...hit, objectId: id };
      }
      continue;
    }
    const accel = accelOf(mesh, state.objects[id].transform);
    if (!accel.bvh.closest(ox, oy, oz, dx, dy, dz, 0, limit)) continue;
    const t = accel.bvh.hitT;
    // Of two hits at the same distance the first object wins.
    if (best && t >= limit) continue;
    limit = t;
    const o = accel.bvh.hitTriangle * 9;
    const q = accel.positions;
    const e1 = [q[o + 3] - q[o], q[o + 4] - q[o + 1], q[o + 5] - q[o + 2]];
    const e2 = [q[o + 6] - q[o], q[o + 7] - q[o + 1], q[o + 8] - q[o + 2]];
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    const normal: Vec3 = [n[0] / length + 0, n[1] / length + 0, n[2] / length + 0];
    best = {
      objectId: id,
      point: [ox + dx * t, oy + dy * t, oz + dz * t],
      normal,
      distance: t,
      faceIndex: accel.triToFace[accel.bvh.hitTriangle],
      frontFacing: normal[0] * dx + normal[1] * dy + normal[2] * dz < 0,
    };
  }
  return best;
}

const IDENTITY: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

/** Inverse of a 3x4 affine matrix (row-major), or null if singular. */
function invertAffine(m: readonly number[]): number[] | null {
  const [a, b, c, tx, d, e, f, ty, g, h, i, tz] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (Math.abs(det) < 1e-12) return null;
  const r = 1 / det;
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
  const accel = accelOf(mesh, IDENTITY);
  let best: (RayHit & { instanceId: string }) | null = null;
  let limit = maxDistance;
  for (const item of set.instances?.items ?? []) {
    if (item.visible === false) continue;
    const m = transformMatrix(instanceWorldTransform(set, item));
    const inv = invertAffine(m);
    if (!inv) continue;
    const o = applyMat(inv, origin[0], origin[1], origin[2]);
    // Directions take the linear part only; the ray parameter t stays the same in both spaces.
    const d = [0, 1, 2].map((r) => inv[r * 4] * direction[0] + inv[r * 4 + 1] * direction[1] + inv[r * 4 + 2] * direction[2]);
    if (!accel.bvh.closest(o[0], o[1], o[2], d[0], d[1], d[2], 0, limit)) continue;
    const t = accel.bvh.hitT;
    if (t >= limit) continue;
    limit = t;
    const q = accel.positions;
    const k = accel.bvh.hitTriangle * 9;
    const w = [0, 1, 2].map((c) => applyMat(m, q[k + c * 3], q[k + c * 3 + 1], q[k + c * 3 + 2]));
    const e1 = [w[1][0] - w[0][0], w[1][1] - w[0][1], w[1][2] - w[0][2]];
    const e2 = [w[2][0] - w[0][0], w[2][1] - w[0][1], w[2][2] - w[0][2]];
    let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (determinant(m) < 0) n = n.map((v) => -v);
    const length = Math.hypot(n[0], n[1], n[2]) || 1;
    const normal: Vec3 = [n[0] / length + 0, n[1] / length + 0, n[2] / length + 0];
    best = {
      objectId: '',
      instanceId: item.id,
      point: [origin[0] + direction[0] * t, origin[1] + direction[1] * t, origin[2] + direction[2] * t],
      normal,
      distance: t,
      faceIndex: accel.triToFace[accel.bvh.hitTriangle],
      frontFacing: normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2] < 0,
    };
  }
  return best;
}
