// Bone matrices of an armature: where every bone stands in the pose. DOM-free.
//
// Matrices are affine, row-major 3x4 like core/modifiers/boolean.ts `Mat` ([m00 m01 m02 tx, m10 ...]); the matrices of
// all bones are in one Float64Array, 12 numbers per bone, in the order of `armature.bones`. They are TRUE matrices
// (no shear approximation as in core/hierarchy.ts), because engines multiply joints the same way:
//
//   rest(b)    = T(position) * R(rotation)                       the bone in ARMATURE space
//   matrix(b)  = matrix(parent) * rest(parent)^-1 * rest(b) * pose(b)
//   skin(b)    = matrix(b) * rest(b)^-1                          what moves a vertex that sits on the bone at rest
//
// `pose(b)` = T(position) * R(rotation) * S(scale), the offset from the rest pose in the bone's own frame. A bone
// at rest has `matrix(b) == rest(b)` and `skin(b) == identity`.
import { transformMatrix } from '../modifiers/boolean';
import type { Armature, Bone, BonePose, Transform, Vec3 } from '../types';

/** Numbers per bone matrix. */
export const MAT = 12;
type Mat = ArrayLike<number>;

export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `a * b` (b first, then a). */
export function mul(a: Mat, b: Mat, out: number[] | Float64Array = new Array<number>(12), at = 0): number[] | Float64Array {
  // Written to a temporary row first, so `out` may be one of the inputs.
  for (let r = 0; r < 3; r++) {
    const [a0, a1, a2] = [a[r * 4], a[r * 4 + 1], a[r * 4 + 2]];
    const row = [
      a0 * b[0] + a1 * b[4] + a2 * b[8],
      a0 * b[1] + a1 * b[5] + a2 * b[9],
      a0 * b[2] + a1 * b[6] + a2 * b[10],
      a0 * b[3] + a1 * b[7] + a2 * b[11] + a[r * 4 + 3],
    ];
    for (let c = 0; c < 4; c++) out[at + r * 4 + c] = row[c];
  }
  return out;
}

/** The inverse of an affine matrix, or null if its 3x3 part is singular. */
export function invert(m: Mat): number[] | null {
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
  if (!(Math.abs(det) > 1e-12)) return null;
  // prettier-ignore
  const i = [
    (m[5] * m[10] - m[6] * m[9]) / det, (m[2] * m[9] - m[1] * m[10]) / det, (m[1] * m[6] - m[2] * m[5]) / det,
    (m[6] * m[8] - m[4] * m[10]) / det, (m[0] * m[10] - m[2] * m[8]) / det, (m[2] * m[4] - m[0] * m[6]) / det,
    (m[4] * m[9] - m[5] * m[8]) / det,  (m[1] * m[8] - m[0] * m[9]) / det,  (m[0] * m[5] - m[1] * m[4]) / det,
  ];
  const t = [m[3], m[7], m[11]];
  return [
    i[0], i[1], i[2], -(i[0] * t[0] + i[1] * t[1] + i[2] * t[2]),
    i[3], i[4], i[5], -(i[3] * t[0] + i[4] * t[1] + i[5] * t[2]),
    i[6], i[7], i[8], -(i[6] * t[0] + i[7] * t[1] + i[8] * t[2]),
  ];
}

/** The point `p` taken through `m`. */
export const transformPoint = (m: Mat, p: readonly number[]): Vec3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];

const ZERO: Vec3 = [0, 0, 0];
const ONE: Vec3 = [1, 1, 1];

/** The matrix of a transform given as position / rotation (Euler XYZ degrees) / scale. */
export const matrixOf = (position: Vec3, rotation: Vec3, scale: Vec3 = ONE): Mat => transformMatrix({ position, rotation, scale } satisfies Transform);

/** The rest matrix of a bone in armature space. */
export const restMatrix = (bone: Bone): Mat => matrixOf(bone.position, bone.rotation);

/** The offset of a pose as a matrix. */
export const poseMatrix = (pose: BonePose | undefined): Mat => (pose ? matrixOf(pose.position ?? ZERO, pose.rotation ?? ZERO, pose.scale ?? ONE) : IDENTITY);

/** Whether a pose changes nothing. */
export const isRestPose = (pose: BonePose | undefined): boolean =>
  !pose || ((!pose.position || pose.position.every((v) => v === 0)) && (!pose.rotation || pose.rotation.every((v) => v === 0)) && (!pose.scale || pose.scale.every((v) => v === 1)));

/** Whether the whole pose of an armature is the rest pose. */
export const isRestArmature = (armature: Armature): boolean => !armature.pose || Object.values(armature.pose).every(isRestPose);

/** Index of every bone by id. */
export function boneIndex(armature: Armature): Map<string, number> {
  return new Map(armature.bones.map((bone, i) => [bone.id, i]));
}

/**
 * The rest matrices (armature space) of all bones: 12 numbers per bone, in the order of `armature.bones`.
 */
export function restMatrices(armature: Armature): Float64Array {
  const out = new Float64Array(armature.bones.length * MAT);
  armature.bones.forEach((bone, i) => out.set(restMatrix(bone), i * MAT));
  return out;
}

/**
 * The matrices (armature space) of all bones in the pose of `armature` (or in `pose`, by bone id, instead): 12 numbers
 * per bone, in the order of `armature.bones`. A bone whose parent is not listed before it counts as a root.
 */
export function poseMatrices(armature: Armature, pose: Readonly<Record<string, BonePose>> | undefined = armature.pose): Float64Array {
  const { bones } = armature;
  const out = new Float64Array(bones.length * MAT);
  const rest = restMatrices(armature);
  const index = boneIndex(armature);
  const restOf = (i: number) => rest.subarray(i * MAT, i * MAT + MAT);
  bones.forEach((bone, i) => {
    const offset = poseMatrix(pose && Object.hasOwn(pose, bone.id) ? pose[bone.id] : undefined);
    const p = bone.parentId === null ? undefined : index.get(bone.parentId);
    if (p === undefined || p >= i) {
      mul(restOf(i), offset, out, i * MAT);
      return;
    }
    // matrix(parent) * rest(parent)^-1 * rest(bone) * pose(bone)
    const local = mul(invert(restOf(p)) ?? IDENTITY, restOf(i));
    mul(mul(out.subarray(p * MAT, p * MAT + MAT), local), offset, out, i * MAT);
  });
  return out;
}

/** What moves vertices: `matrix(b) * rest(b)^-1` for every bone (12 numbers per bone). */
export function skinMatrices(armature: Armature, pose: Readonly<Record<string, BonePose>> | undefined = armature.pose): Float64Array {
  const posed = poseMatrices(armature, pose);
  const rest = restMatrices(armature);
  const out = new Float64Array(posed.length);
  for (let i = 0; i < armature.bones.length; i++) {
    const inverse = invert(rest.subarray(i * MAT, i * MAT + MAT)) ?? IDENTITY;
    mul(posed.subarray(i * MAT, i * MAT + MAT), inverse, out, i * MAT);
  }
  return out;
}

/** Head and tail of a bone in armature space for a given bone matrix. */
export function boneEnds(matrix: Mat, bone: Pick<Bone, 'length'>): { head: Vec3; tail: Vec3 } {
  return { head: transformPoint(matrix, ZERO), tail: transformPoint(matrix, [0, bone.length, 0]) };
}
