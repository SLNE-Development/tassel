// What armatures and bones are made of: finding bones, and the two ways to state a rest pose (position + rotation +
// length, or head + tail + roll). DOM-free.
import { eulerMatrix, matrixEuler, type Mat3 } from '../transformMath';
import { own } from '../state';
import type { Armature, Bone, DocState, SceneObject, Vec3 } from '../types';

/** An object without geometry that the viewport draws as a marker: an empty or an armature. */
export const isMarker = (obj: Pick<SceneObject, 'empty' | 'armature'>): boolean => obj.empty !== undefined || obj.armature !== undefined;

/** The armature of an object that is one, or an error that says what it is instead. */
export function requireArmature(state: DocState, id: string): SceneObject & { readonly armature: Armature } {
  const obj = own(state.objects, id);
  if (!obj) throw new Error(`Object "${id}" does not exist`);
  if (!obj.armature) throw new Error(`"${obj.name}" is not an armature (create one with armature.create)`);
  return obj as SceneObject & { readonly armature: Armature };
}

/** The bone of `armature` that `ref` names: an id, or else an exact name. */
export function findBone(armature: Armature, ref: string): Bone | undefined {
  return armature.bones.find((b) => b.id === ref) ?? armature.bones.find((b) => b.name === ref);
}

/** Like `findBone`, but throws a readable error. */
export function requireBone(armature: Armature, ref: string): Bone {
  const bone = findBone(armature, ref);
  if (!bone) {
    const names = armature.bones.map((b) => b.name);
    throw new Error(`The armature has no bone "${ref}"${names.length > 0 ? ` (it has: ${names.slice(0, 20).join(', ')}${names.length > 20 ? ', ...' : ''})` : ' (it has no bones yet)'}`);
  }
  return bone;
}

/** A root bone (`Armature.rootBone`) that exists and has no parent bone. */
export interface RootBone {
  readonly armatureId: string;
  readonly boneId: string;
}

/** The root bones of the armatures of a document, in outliner order; a `rootBone` that is gone or has a parent is left out. */
export function rootBonesOf(state: Pick<DocState, 'objects' | 'order'>): RootBone[] {
  const out: RootBone[] = [];
  for (const id of state.order) {
    const armature = state.objects[id]?.armature;
    const root = armature?.rootBone === undefined ? undefined : armature.bones.find((b) => b.id === armature.rootBone);
    if (root && root.parentId === null) out.push({ armatureId: id, boneId: root.id });
  }
  return out;
}

/** The bones below `id` (all generations), not `id` itself. */
export function boneDescendants(armature: Armature, id: string): Set<string> {
  const out = new Set<string>();
  for (const bone of armature.bones) {
    // Parents come before children, so one pass is enough for a well-formed list; the loop below also covers other orders.
    if (bone.parentId === id || (bone.parentId !== null && out.has(bone.parentId))) out.add(bone.id);
  }
  let size = -1;
  while (size !== out.size) {
    size = out.size;
    for (const bone of armature.bones) if (bone.parentId !== null && out.has(bone.parentId)) out.add(bone.id);
  }
  return out;
}

/** The bones with their parents before their children (stable otherwise). A parent that is not in the list makes a root; a cycle is cut at its first bone. */
export function parentsFirst(bones: readonly Bone[]): Bone[] {
  const byId = new Map(bones.map((b) => [b.id, b]));
  const out: Bone[] = [];
  const placed = new Set<string>();
  const state = new Map<string, 'visiting'>();
  const place = (bone: Bone): void => {
    if (placed.has(bone.id)) return;
    state.set(bone.id, 'visiting');
    const parent = bone.parentId === null ? undefined : byId.get(bone.parentId);
    if (parent && state.get(parent.id) !== 'visiting') place(parent);
    // A parent that is not placed yet is one that is being placed above this bone: a cycle, cut here.
    const kept = parent !== undefined && parent.id !== bone.id && placed.has(parent.id);
    placed.add(bone.id);
    out.push(kept || bone.parentId === null ? bone : { ...bone, parentId: null });
  };
  for (const bone of bones) place(bone);
  return out;
}

// ---------------------------------------------------------------------------------------------------------
// Head, tail and roll

/** The rotation that turns +Y to `direction` by the shortest way (a unit vector). */
export function arcRotation(direction: Vec3): Mat3 {
  const [x, y, z] = direction;
  // Straight down: any turn about a horizontal axis will do.
  if (y < -1 + 1e-12) return [1, 0, 0, 0, -1, 0, 0, 0, -1];
  // Axis = +Y x d = (z, 0, -x); angle between them has cos = y.
  const k = 1 / (1 + y);
  const [ax, az] = [z, -x];
  // Rodrigues with the axis not normalised: R = I + [a]x + [a]x^2 / (1 + y).
  // prettier-ignore
  return [
    1 - az * az * k,  -az,             ax * az * k,
    az,                1 - (ax * ax + az * az) * k, -ax,
    ax * az * k,       ax,             1 - ax * ax * k,
  ];
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** The rotation of a bone that points from `head` to `tail` and is turned `roll` degrees about its own axis. */
export function boneRotation(head: Vec3, tail: Vec3, roll: number): { rotation: Vec3; matrix: Mat3; length: number } {
  const d = sub(tail, head);
  const length = Math.hypot(d[0], d[1], d[2]);
  if (!(length > 1e-9)) throw new Error('The head and the tail of a bone must not be in the same place');
  const arc = arcRotation([d[0] / length, d[1] / length, d[2] / length]);
  const r = (roll * Math.PI) / 180;
  const [c, s] = [Math.cos(r), Math.sin(r)];
  // The roll about the bone's own Y axis, applied first: arc * Ry(roll).
  const spin: Mat3 = [c, 0, s, 0, 1, 0, -s, 0, c];
  const matrix = mul3(arc, spin);
  return { rotation: matrixEuler(matrix), matrix, length };
}

const mul3 = (a: Mat3, b: Mat3): number[] => {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return out;
};

/** Head, tail (armature space) and roll in degrees of a bone. */
export function headTailRoll(bone: Pick<Bone, 'position' | 'rotation' | 'length'>): { head: Vec3; tail: Vec3; roll: number } {
  const m = eulerMatrix(bone.rotation);
  // The bone's +Y axis is the second column.
  const direction: Vec3 = [m[1], m[4], m[7]];
  const tail: Vec3 = [bone.position[0] + direction[0] * bone.length, bone.position[1] + direction[1] * bone.length, bone.position[2] + direction[2] * bone.length];
  // Take the shortest-arc turn away: what is left is the turn about the bone's own axis.
  const arc = arcRotation(direction);
  const left = mul3(transpose3(arc), m);
  const roll = (Math.atan2(left[2], left[0]) * 180) / Math.PI;
  return { head: [...bone.position], tail, roll: Math.abs(roll) < 1e-9 ? 0 : Math.round(roll * 1e6) / 1e6 };
}

const transpose3 = (m: Mat3): number[] => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** `round` to 6 decimals, without -0. */
export const tidy = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;
export const tidyVec = (v: readonly number[]): Vec3 => [tidy(v[0]), tidy(v[1]), tidy(v[2])];
