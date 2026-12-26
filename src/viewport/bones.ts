// How armatures look: like an empty, an armature has no geometry of its own, so the viewport draws a marker made of
// octahedra, one per bone, in the pose (see empties.ts for the same idea). The marker goes through the same path as
// every mesh (geometry store, selection colours); its faces are what a click hits.
import { MAT, poseMatrices, transformPoint } from '../core/rig/pose';
import type { Armature, PolyMesh, Vec3 } from '../core/types';

/** The ring of an octahedron sits this far along the bone, and is this wide (shares of the bone length). */
const RING_AT = 0.12;
const RING_WIDTH = 0.1;

function build(armature: Armature): PolyMesh {
  const positions: number[] = [];
  const faces: number[][] = [];
  const matrices = poseMatrices(armature);
  armature.bones.forEach((bone, i) => {
    const m = matrices.subarray(i * MAT, i * MAT + MAT);
    const [at, w] = [bone.length * RING_AT, bone.length * RING_WIDTH];
    // Head, tail and the four points of the ring, in the bone's own frame (+Y along the bone).
    const local: Vec3[] = [[0, 0, 0], [0, bone.length, 0], [w, at, 0], [0, at, w], [-w, at, 0], [0, at, -w]];
    const base = positions.length / 3;
    for (const p of local) positions.push(...transformPoint(m, p));
    for (let k = 0; k < 4; k++) {
      const [a, b] = [base + 2 + k, base + 2 + ((k + 1) % 4)];
      faces.push([base, a, b], [base + 1, b, a]);
    }
  });
  return { positions, faces };
}

/** Triangles of the marker per bone (see `build`): the face index of a click divided by this is the bone's index. */
export const FACES_PER_BONE = 8;

/** The bone a hit on the marker's triangle `face` belongs to (an index into `armature.bones`), or -1 if there is none. */
export function boneAtFace(armature: Armature, face: number): number {
  const index = Math.floor(face / FACES_PER_BONE);
  return face >= 0 && index < armature.bones.length ? index : -1;
}

/** The twelve edges of the octahedra of the bones in `only` (all bones without it), in the pose of `armature`: line segments, 6 floats each, in armature space. */
export function boneEdges(armature: Armature, only?: ReadonlySet<string>): Float32Array {
  const matrices = poseMatrices(armature);
  const out: number[] = [];
  armature.bones.forEach((bone, i) => {
    if (only && !only.has(bone.id)) return;
    const m = matrices.subarray(i * MAT, i * MAT + MAT);
    const [at, w] = [bone.length * RING_AT, bone.length * RING_WIDTH];
    const head = transformPoint(m, [0, 0, 0]);
    const tail = transformPoint(m, [0, bone.length, 0]);
    const ring = ([[w, at, 0], [0, at, w], [-w, at, 0], [0, at, -w]] as Vec3[]).map((p) => transformPoint(m, p));
    for (let k = 0; k < 4; k++) out.push(...head, ...ring[k], ...tail, ...ring[k], ...ring[k], ...ring[(k + 1) % 4]);
  });
  return new Float32Array(out);
}

const built = new WeakMap<Armature, PolyMesh>();

/** The marker of an armature (the same mesh object as long as the armature does not change). */
export function armatureMarker(armature: Armature): PolyMesh {
  let mesh = built.get(armature);
  if (!mesh) built.set(armature, (mesh = build(armature)));
  return mesh;
}
