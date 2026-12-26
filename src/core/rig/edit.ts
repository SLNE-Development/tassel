// Editing the bones of an armature: adding, changing, renaming, deleting. Pure functions on `Armature` and, for the
// parts that reach into other objects (weights, bone parents), on the document. DOM-free.
//
// A bone is stored as position + rotation + length in ARMATURE space. Callers may state it as `head` / `tail` / `roll`
// or as position / rotation / length, in armature space or in WORLD space (`space`): `restFrom` turns any of these
// into the stored form.
import { transformMatrix } from '../modifiers/boolean';
import { objectIndex } from '../objectIndex';
import { newId, own, uniqueName } from '../state';
import { eulerMatrix, matrixEuler, type Mat3 } from '../transformMath';
import type { Armature, Bone, BonePose, DocState, SceneObject, Transform, Vec3 } from '../types';
import { boneDescendants, boneRotation, findBone, headTailRoll, parentsFirst, requireBone, tidy, tidyVec } from './model';
import { boneEnds, invert, MAT, poseMatrices, transformPoint } from './pose';
import { remapWeights } from './weights';

/** A bone as a caller states it. In `add` the parent is a bone name or id; null or absent = a root. */
export interface BoneSpec {
  name?: string;
  parent?: string | null;
  head?: Vec3;
  tail?: Vec3;
  roll?: number;
  position?: Vec3;
  rotation?: Vec3;
  length?: number;
  connected?: boolean;
  deform?: boolean;
}

// ---------------------------------------------------------------------------------------------------------
// Spaces

/** How values of a space are taken into armature space. */
interface Space {
  point(p: readonly number[]): Vec3;
  unpoint(p: readonly number[]): Vec3;
  rotation(m: Mat3): Mat3;
  unrotation(m: Mat3): Mat3;
}

const transpose = (m: Mat3): number[] => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const times = (a: Mat3, b: Mat3): number[] => {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return out;
};

const ARMATURE_SPACE: Space = { point: (p) => [p[0], p[1], p[2]], unpoint: (p) => [p[0], p[1], p[2]], rotation: (m) => m, unrotation: (m) => m };

/** Values given in the world, for an armature object that stands at `transform`. */
export function worldSpace(transform: Transform): Space {
  const m = transformMatrix(transform);
  const inverse = invert(m);
  if (!inverse) throw new Error('The armature has a scale of 0 on an axis, so values cannot be given in world space');
  const turn = eulerMatrix(transform.rotation);
  return {
    point: (p) => transformPoint(inverse, p),
    unpoint: (p) => transformPoint(m, p),
    rotation: (r) => times(transpose(turn), r),
    unrotation: (r) => times(turn, r),
  };
}

/** The space named by a command: 'armature' or 'world' (needs the armature object's transform). */
export const spaceOf = (space: 'armature' | 'world', transform: Transform): Space => (space === 'world' ? worldSpace(transform) : ARMATURE_SPACE);

// ---------------------------------------------------------------------------------------------------------
// Rest poses

/** The pose of a bone from a spec in the stored form. `current` = the bone being changed (its values stand for what the spec leaves out). */
export function restFrom(spec: BoneSpec, space: Space, current: Bone | undefined, fallbackHead?: Vec3): Pick<Bone, 'position' | 'rotation' | 'length'> {
  if (spec.tail !== undefined && (spec.length !== undefined || spec.rotation !== undefined)) throw new Error('Give a bone either head/tail(/roll) or position/rotation/length, not both');
  if (spec.rotation !== undefined && spec.roll !== undefined) throw new Error('Give either `rotation` or `roll`, not both');
  // The bone as it is, in the space the values are given in.
  const now = current && {
    head: space.unpoint(current.position),
    ends: headTailRoll(current),
    matrix: space.unrotation(eulerMatrix(current.rotation)),
  };
  const nowTail = now && space.unpoint(now.ends.tail);
  const nowRoll = (): number => {
    // Roll relative to the shortest turn, in this space.
    if (!now) return 0;
    const m = now.matrix;
    return headTailRoll({ position: now.head, rotation: matrixEuler(m), length: current!.length }).roll;
  };

  const head = spec.head ?? spec.position ?? now?.head ?? fallbackHead;
  if (head === undefined) throw new Error('A bone needs `head` (or `position`), unless it is connected to a parent');
  let matrix: Mat3;
  let tail: Vec3;
  if (spec.tail !== undefined) {
    const turned = boneRotation(head, spec.tail, spec.roll ?? nowRoll());
    matrix = turned.matrix;
    tail = spec.tail;
  } else {
    const length = spec.length ?? current?.length;
    if (spec.rotation !== undefined) matrix = eulerMatrix(spec.rotation);
    else if (spec.roll !== undefined) {
      const along = nowTail && now ? ([nowTail[0] - now.head[0], nowTail[1] - now.head[1], nowTail[2] - now.head[2]] as Vec3) : ([0, 1, 0] as Vec3);
      matrix = boneRotation([0, 0, 0], along, spec.roll).matrix;
    } else matrix = now?.matrix ?? eulerMatrix([0, 0, 0]);
    if (length === undefined) throw new Error('A bone needs `tail`, or `length` (with an optional `rotation`)');
    tail = [head[0] + matrix[1] * length, head[1] + matrix[4] * length, head[2] + matrix[7] * length];
  }
  const position = space.point(head);
  const end = space.point(tail);
  const length = Math.hypot(end[0] - position[0], end[1] - position[1], end[2] - position[2]);
  if (!(length > 1e-9)) throw new Error('A bone must have a length above 0');
  return { position: tidyVec(position), rotation: tidyVec(matrixEuler(space.rotation(matrix))), length: tidy(length) };
}

/** The tail of a bone in armature space. */
export const tailOf = (bone: Bone): Vec3 => headTailRoll(bone).tail;

/**
 * Moves the heads of connected bones onto the tails of their parents (so the tail follows, rotation and length stay).
 * Bones are listed parents first. Returns the same list when nothing moves.
 */
export function snapConnected(bones: readonly Bone[]): readonly Bone[] {
  const byId = new Map<string, Bone>();
  let changed = false;
  const out = bones.map((bone) => {
    let next = bone;
    const parent = bone.parentId === null ? undefined : byId.get(bone.parentId);
    if (bone.connected && parent) {
      const tail = tidyVec(tailOf(parent));
      if (tail.some((v, i) => Math.abs(v - bone.position[i]) > 1e-6)) {
        next = { ...bone, position: tail };
        changed = true;
      }
    } else if (bone.connected) {
      // Nothing to be connected to.
      const { connected: _connected, ...rest } = bone;
      next = rest;
      changed = true;
    }
    byId.set(next.id, next);
    return next;
  });
  return changed ? out : bones;
}

// ---------------------------------------------------------------------------------------------------------
// Adding, changing, renaming

/** The names that `armature` has, for `uniqueName`. */
const namesOf = (bones: readonly Bone[]) => bones.map((b) => b.name);

/** `parent` as a bone id of `bones`: a bone name or id, null / undefined = none. Throws for an unknown bone. */
function parentRef(bones: readonly Bone[], parent: string | null | undefined): string | null {
  if (parent === null || parent === undefined) return null;
  return requireBone({ bones }, parent).id;
}

/** `armature` with the bones added, in the order given; a later bone may name an earlier one as its parent. Names that are taken get a suffix. */
export function addBones(armature: Armature, specs: readonly (BoneSpec & { name: string })[], space: Space): { armature: Armature; added: Bone[] } {
  let bones = [...armature.bones];
  const added: Bone[] = [];
  for (const spec of specs) {
    const parentId = parentRef(bones, spec.parent);
    const parent = parentId === null ? undefined : bones.find((b) => b.id === parentId);
    if (spec.connected && !parent) throw new Error(`Bone "${spec.name}" is connected, so it needs a parent`);
    const fallbackHead = spec.connected && parent ? space.unpoint(tailOf(parent)) : undefined;
    const rest = restFrom(spec, space, undefined, fallbackHead);
    const bone: Bone = {
      id: newId(),
      name: uniqueName(namesOf(bones), spec.name),
      parentId,
      ...rest,
      ...(spec.connected ? { connected: true } : {}),
      ...(spec.deform === false ? { deform: false } : {}),
    };
    bones = [...bones, bone];
    added.push(bone);
  }
  const snapped = snapConnected(bones);
  return { armature: { ...armature, bones: snapped as Bone[] }, added: added.map((b) => snapped.find((s) => s.id === b.id)!) };
}

/** `armature` with the listed bones changed (`bone`: name or id). Names stay unique; a parent may not be the bone itself or below it. */
export function updateBones(armature: Armature, items: readonly (BoneSpec & { bone: string })[], space: Space): { armature: Armature; changed: string[] } {
  let bones = [...armature.bones];
  const changed: string[] = [];
  let reorder = false;
  for (const item of items) {
    const current = requireBone({ bones }, item.bone);
    const at = bones.findIndex((b) => b.id === current.id);
    let parentId = current.parentId;
    if (item.parent !== undefined) {
      parentId = parentRef(bones, item.parent);
      if (parentId === current.id || (parentId !== null && boneDescendants({ bones }, current.id).has(parentId))) throw new Error(`"${findBone({ bones }, item.parent as string)?.name}" is below "${current.name}", so it cannot become its parent`);
    }
    if (item.name !== undefined && item.name !== current.name && bones.some((b) => b.name === item.name)) throw new Error(`The armature already has a bone named "${item.name}"`);
    const connected = item.connected ?? (parentId === null ? false : current.connected === true);
    if (connected && parentId === null) throw new Error(`Bone "${current.name}" is connected, so it needs a parent`);
    const geometry = item.head ?? item.tail ?? item.roll ?? item.position ?? item.rotation ?? item.length;
    const rest = geometry === undefined ? {} : restFrom(item, space, current);
    const next: Bone = {
      ...current,
      ...rest,
      ...(item.name !== undefined ? { name: item.name } : {}),
      parentId,
    };
    const { connected: _c, deform: _d, ...base } = next;
    const flags = { ...(connected ? { connected: true as const } : {}), ...((item.deform ?? current.deform) === false ? { deform: false as const } : {}) };
    bones[at] = { ...base, ...flags };
    if (parentId !== current.parentId) reorder = true;
    changed.push(current.id);
  }
  if (reorder) bones = parentsFirst(bones);
  return { armature: { ...armature, bones: snapConnected(bones) as Bone[] }, changed: [...new Set(changed)] };
}

/** `armature` with one bone renamed. */
export function renameBone(armature: Armature, ref: string, name: string): Armature {
  return updateBones(armature, [{ bone: ref, name }], ARMATURE_SPACE).armature;
}

// ---------------------------------------------------------------------------------------------------------
// Deleting

/**
 * `armature` without the listed bones: their children go to the nearest ancestor that stays (a child keeps its
 * place, so it is no longer connected unless its parent is the same). `heir(id)` says where a deleted bone's parts
 * go: its nearest ancestor that stays, or null.
 */
export function deleteBones(armature: Armature, ids: ReadonlySet<string>): { armature: Armature; heir: (id: string) => string | null } {
  const byId = new Map(armature.bones.map((b) => [b.id, b]));
  const heir = (id: string): string | null => {
    const seen = new Set<string>();
    for (let at = byId.get(id)?.parentId ?? null; at !== null && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
      seen.add(at);
      if (!ids.has(at)) return at;
    }
    return null;
  };
  const bones = armature.bones
    .filter((b) => !ids.has(b.id))
    .map((bone): Bone => {
      if (bone.parentId === null || !ids.has(bone.parentId)) return bone;
      const { connected: _connected, ...rest } = bone;
      return { ...rest, parentId: heir(bone.id) };
    });
  const pose: Record<string, BonePose> = {};
  for (const [id, p] of Object.entries(armature.pose ?? {})) if (!ids.has(id)) pose[id] = p;
  const { pose: _pose, ...rest } = armature;
  return { armature: { ...rest, bones: snapConnected(bones) as Bone[], ...(Object.keys(pose).length > 0 ? { pose } : {}) }, heir };
}

/**
 * The objects of `state` after deleting bones of the armature object `armatureId`: the weights of meshes bound to it
 * move to the parent of a deleted bone (or are dropped without one), objects attached to a deleted bone go to its heir.
 */
export function deleteBonesInState(state: DocState, armatureId: string, ids: ReadonlySet<string>): { objects: Record<string, SceneObject>; heir: (id: string) => string | null } {
  const object = state.objects[armatureId];
  const result = deleteBones(object.armature!, ids);
  const objects: Record<string, SceneObject> = { ...state.objects, [armatureId]: { ...object, armature: result.armature } };
  for (const [id, obj] of Object.entries(state.objects)) {
    if (obj.skin?.armatureId === armatureId && obj.mesh.weights) {
      const weights = remapWeights(obj.mesh.weights, (b) => (ids.has(b) ? null : b), result.heir);
      if (weights !== obj.mesh.weights) objects[id] = { ...obj, mesh: { ...obj.mesh, weights } };
    }
    if (obj.parentId === armatureId && obj.parentBone !== undefined && ids.has(obj.parentBone)) {
      const { parentBone: _gone, ...rest } = objects[id];
      const next = result.heir(obj.parentBone);
      objects[id] = next === null ? rest : { ...rest, parentBone: next };
    }
  }
  return { objects, heir: result.heir };
}

// ---------------------------------------------------------------------------------------------------------
// Repair

/**
 * References that cannot hold are dropped, the objects stay where they are: `skin` of an object whose armature is
 * gone (with its weights), `parentBone` without a parent that is an armature with that bone. The same record if all is well.
 */
export function repairRig(objects: Readonly<Record<string, SceneObject>>): Readonly<Record<string, SceneObject>> {
  let fixed: Record<string, SceneObject> | null = null;
  for (const id of objectIndex(objects).rigged) {
    const obj = objects[id];
    let next = obj;
    if (next.skin && !own(objects, next.skin.armatureId)?.armature) {
      const { skin: _skin, ...rest } = next;
      const { weights: _weights, ...mesh } = rest.mesh;
      next = { ...rest, mesh };
    }
    if (next.parentBone !== undefined) {
      const parent = next.parentId === undefined ? undefined : own(objects, next.parentId);
      if (!parent?.armature || !parent.armature.bones.some((b) => b.id === next.parentBone)) {
        const { parentBone: _gone, ...rest } = next;
        next = rest;
      }
    }
    if (next !== obj) (fixed ??= { ...objects })[id] = next;
  }
  return fixed ?? objects;
}

/** The weights of every bound mesh keep to the bones of their armature; used after a file was read. */
export function repairSkins(objects: Readonly<Record<string, SceneObject>>): Readonly<Record<string, SceneObject>> {
  let fixed: Record<string, SceneObject> | null = null;
  for (const [id, obj] of Object.entries(objects)) {
    const weights = obj.mesh.weights;
    if (!weights) continue;
    const armature = obj.skin ? own(objects, obj.skin.armatureId)?.armature : undefined;
    if (!armature) {
      const { weights: _weights, ...mesh } = obj.mesh;
      (fixed ??= { ...objects })[id] = { ...obj, mesh };
      continue;
    }
    const known = new Set(armature.bones.map((b) => b.id));
    const mapped = remapWeights(weights, (b) => (known.has(b) ? b : null));
    if (mapped !== weights) (fixed ??= { ...objects })[id] = { ...obj, mesh: { ...obj.mesh, weights: mapped } };
  }
  return fixed ?? objects;
}

// ---------------------------------------------------------------------------------------------------------
// Describing

/** A bone as commands report it: ids, names, and the rest pose as head / tail / roll in the chosen space. */
export function describeBone(armature: Armature, bone: Bone, space: Space = ARMATURE_SPACE) {
  const { head, tail, roll } = headTailRoll(bone);
  return {
    id: bone.id,
    name: bone.name,
    parent: bone.parentId === null ? null : (armature.bones.find((b) => b.id === bone.parentId)?.name ?? null),
    parentId: bone.parentId,
    head: tidyVec(space.unpoint(head)),
    tail: tidyVec(space.unpoint(tail)),
    roll,
    length: bone.length,
    position: bone.position,
    rotation: bone.rotation,
    connected: bone.connected === true,
    deform: bone.deform !== false,
  };
}

/** Head and tail of every bone in the pose, in armature space: `[id, { head, tail }]`. */
export function posedEnds(armature: Armature): Map<string, { head: Vec3; tail: Vec3 }> {
  const matrices = poseMatrices(armature);
  return new Map(armature.bones.map((bone, i) => [bone.id, boneEnds(matrices.subarray(i * MAT, i * MAT + MAT), bone)]));
}
