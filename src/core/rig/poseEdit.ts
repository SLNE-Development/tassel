// What dragging a bone with the gizmo means for the document: the pose a bone gets when its matrix is moved, the rest
// pose it gets in bone editing, and the bone an extrusion adds. Pure functions, DOM-free; the viewport only feeds them.
import { animatedArmatureIds } from '../animation';
import { matrixEuler } from '../transformMath';
import type { Armature, Bone, BonePose, DocState, Vec3 } from '../types';
import { tailOf, type BoneSpec } from './edit';
import { IDENTITY, MAT, invert, mul, poseMatrices, restMatrix } from './pose';

export type GizmoKind = 'translate' | 'rotate' | 'scale';

type Mat = ArrayLike<number>;

const round = (n: number): number => Math.round(n * 1e6) / 1e6 + 0;
const roundVec = (v: readonly number[]): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/**
 * The matrix a bone has when its pose is the identity: its parent's posed matrix times the rest matrix relative to the
 * parent (just the rest matrix for a root). `matrices` are the matrices of the armature in the pose it is shown in.
 */
export function baseMatrix(armature: Armature, matrices: Float64Array, index: number): number[] {
  const bone = armature.bones[index];
  const rest = restMatrix(bone);
  const parent = bone.parentId === null ? -1 : armature.bones.findIndex((b) => b.id === bone.parentId);
  if (parent < 0 || parent >= index) return Array.from(rest);
  const parentRest = invert(restMatrix(armature.bones[parent])) ?? IDENTITY;
  return Array.from(mul(matrices.subarray(parent * MAT, parent * MAT + MAT), mul(parentRest, rest)));
}

/** The pose that takes a bone from `base` to `matrix` (both in armature space): position, Euler XYZ degrees and scale. */
export function poseBetween(base: Mat, matrix: Mat): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const local = mul(invert(base) ?? IDENTITY, matrix);
  const column = (c: number): Vec3 => [local[c], local[4 + c], local[8 + c]];
  const scale = [0, 1, 2].map((c) => Math.hypot(...column(c))) as Vec3;
  const turn = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => (scale[c] > 1e-12 ? local[r * 4 + c] / scale[c] : r === c ? 1 : 0)));
  return { position: [local[3], local[7], local[11]], rotation: matrixEuler(turn), scale };
}

/**
 * The pose of bone `index` after the gizmo moved it to `matrix` (armature space). Only the channel of the gizmo (`kind`)
 * changes, the other two stay as they were in `start`, so that a rotation never nudges the position by rounding.
 * Scales are never negative (a negative pose scale is refused, it would turn the skinned mesh inside out).
 */
export function draggedPose(armature: Armature, index: number, matrix: Mat, kind: GizmoKind, start: BonePose | undefined): BonePose {
  const base = baseMatrix(armature, poseMatrices(armature), index);
  const at = poseBetween(base, matrix);
  const next: { position?: Vec3; rotation?: Vec3; scale?: Vec3 } = { ...start };
  if (kind === 'translate') next.position = roundVec(at.position);
  else if (kind === 'rotate') next.rotation = roundVec(at.rotation);
  else next.scale = roundVec(at.scale.map((s) => Math.max(0, s)));
  return next;
}

export type PoseChannel = 'position' | 'rotation' | 'scale';

/**
 * The `pose.set` that sets one channel of one bone, the way dragging the gizmo and typing a value do it. With auto-key on
 * the channel is keyed at `frame`. Without it a bone of an armature that is animated (has bone keys) is posed like an
 * animated object: channels that have keys get a key at `frame`, the others change the static pose. Else the static pose changes.
 */
export function poseSetParams(state: DocState, armatureId: string, boneId: string, channel: PoseChannel, value: Vec3, frame: number, autoKey: boolean) {
  const keyed = autoKey ? { frame, autoKey: false } : animatedArmatureIds(state).includes(armatureId) ? { frame, autoKey: true } : {};
  return { armatureId, items: [{ bone: boneId, [channel]: value }], ...keyed };
}

/** `armature` with the pose of one bone replaced, for showing a drag before it is committed. */
export function withBonePose(armature: Armature, boneId: string, pose: BonePose): Armature {
  return { ...armature, pose: { ...armature.pose, [boneId]: pose } };
}

/** One item of `armature.update_bones` as bone editing writes it (values in armature space). */
export interface RestItem {
  bone: string;
  position?: Vec3;
  rotation?: Vec3;
  length?: number;
  head?: Vec3;
  tail?: Vec3;
}

/**
 * The `armature.update_bones` items that bone editing makes of a gizmo move of `bone`. Moving takes the bone along as it
 * is (head and tail); the head of a connected bone sits on the tail of its parent, so there the parent's tail comes along
 * instead. Turning gives a new rotation about the head, scaling stretches the bone along its own axis.
 * `position` and `rotation` are what the gizmo sits at (the bone's head), `scale` what it was scaled by.
 */
export function restEdit(armature: Armature, bone: Bone, kind: GizmoKind, position: Vec3, rotation: Vec3, scale: Vec3): RestItem[] | null {
  if (kind === 'translate') {
    const head = roundVec(position);
    if (head.every((v, i) => v === round(bone.position[i]))) return null;
    const parent = bone.connected && bone.parentId !== null ? armature.bones.find((b) => b.id === bone.parentId) : undefined;
    if (!parent) return [{ bone: bone.id, position: head }];
    const tail = tailOf(bone);
    // The tail goes by as much as the head; the parent follows with its tail, which is this bone's head.
    const moved: Vec3 = [tail[0] + head[0] - bone.position[0], tail[1] + head[1] - bone.position[1], tail[2] + head[2] - bone.position[2]];
    return [
      { bone: parent.id, tail: head },
      { bone: bone.id, head, tail: roundVec(moved) },
    ];
  }
  if (kind === 'rotate') {
    const turned = roundVec(rotation);
    return turned.every((v, i) => v === round(bone.rotation[i])) ? null : [{ bone: bone.id, rotation: turned }];
  }
  // The bone grows along its own Y axis; a negative or zero scale would give no bone.
  const length = round(bone.length * Math.abs(scale[1]));
  return length > 1e-6 && length !== round(bone.length) ? [{ bone: bone.id, length }] : null;
}

/**
 * The items that set the head of `bone` to `head` and leave its tail where it is. The head of a connected bone sits on the
 * tail of its parent, so there the parent's tail moves (the same rule as moving the bone with the gizmo).
 */
export function headEdit(armature: Armature, bone: Bone, head: Vec3, tail: Vec3): RestItem[] {
  const parent = bone.connected && bone.parentId !== null ? armature.bones.find((b) => b.id === bone.parentId) : undefined;
  return parent ? [{ bone: parent.id, tail: head }, { bone: bone.id, head, tail }] : [{ bone: bone.id, head, tail }];
}

/** The bone an extrusion adds at the tail of `bone`: connected to it, the same length and direction. */
export function extrusion(bone: Bone): BoneSpec & { name: string } {
  const head = tailOf(bone);
  const start = bone.position;
  const tail: Vec3 = [head[0] + (head[0] - start[0]), head[1] + (head[1] - start[1]), head[2] + (head[2] - start[2])];
  return { name: bone.name, parent: bone.id, connected: true, tail: roundVec(tail) };
}
