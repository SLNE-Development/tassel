// Skins in glTF files, writing: one skin per armature.
//
//   armature node                      the armature object, with its own transform
//     bone nodes                       their transform is rest * pose relative to the parent bone (`bone` in extras.tessel
//                                      holds the exact rest pose); every bone is a node, deforming ones are joints
//   mesh node of a skinned object      at the root of the scene, no transform, `skin` + JOINTS_0 / WEIGHTS_0
//
// The vertices of a skinned mesh are written in ARMATURE space, as the rest mesh (after the modifiers, before the pose),
// and the inverse bind matrices are the inverse rest matrices, so a loader computes
//
//   world = armatureNode * matrix(bone) * rest(bone)^-1 * vertex     (the same as core/rig/skinning.ts)
//
// Vertices that no deforming bone moves (or the missing share of their weights) use the armature node as one more joint
// (`extras.tessel.armatureJoint` of the skin): its inverse bind matrix is the identity, so they stay where they are.
// glTF ignores the transform of a skinned mesh's node, so the node has none; what is below the object (its children) hangs
// on the hierarchy node of the object, which `planNodes` writes where the object belongs.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { isUniformScale } from '../core/hierarchy';
import { evaluateObject } from '../core/modifiers/evaluate';
import { IDENTITY, boneIndex, invert, mul, poseMatrix, restMatrix } from '../core/rig/pose';
import { skinnedBy } from '../core/rig/skinning';
import { own } from '../core/state';
import type { Animation, Armature, DocState, PolyMesh, Transform, Vec3 } from '../core/types';
import type { ObjectNode, TesselNode } from './gltfNodes';
import { bakeMesh, transformMatrix, type ExportItem, type SkinVertices } from './scene';

type Json = Record<string, unknown>;
type Mat = ArrayLike<number>;

const UNIT: Transform = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };

/** A skinned object of the export. */
export interface SkinnedObject {
  armatureId: string;
  /** Index of its skin in `NodePlan.skins`. */
  skin: number;
}

/** What `planNodes` needs to write skins. */
export interface SkinOptions {
  /** By id of the object. Their items are already in armature space and carry `skin` (see `planSkins`). */
  objects: ReadonlyMap<string, SkinnedObject>;
  /** The armatures that deform an exported mesh, in the order of their skins. */
  armatures: readonly string[];
  /** The armatures whose skin needs the armature node as an extra joint. */
  extra: ReadonlySet<string>;
  warnings: string[];
}

/** One skin: the nodes of an armature and what a glTF skin says about them. */
export interface SkinNodes {
  armatureId: string;
  name: string;
  /** Index of the armature node. */
  node: number;
  /** Node indices of the joints: the deforming bones in the order of the armature, then the armature node if some vertex needs it. */
  joints: number[];
  /** Index of the armature node in `joints`, or -1. */
  extra: number;
  /** 16 numbers per joint, column-major. */
  inverse: Float32Array;
}

/**
 * Per bone, in the order of the armature: its rest pose relative to its parent bone (to the armature node for a root) as a
 * translation and a unit quaternion (x, y, z, w). A bone node is `rest local * pose`, so a pose offset (translation p,
 * rotation q, scale s) becomes the node values `translation + rotation * p`, `rotation * q` and `s`: constant factors on the
 * left, which keep keys exact (a line stays a line, a slerp stays a slerp, a smooth ease stays a cubic).
 */
export function boneLocals(armature: Armature): { position: Vec3; rotation: [number, number, number, number] }[] {
  const index = boneIndex(armature);
  const rest = armature.bones.map(restMatrix);
  return armature.bones.map((bone, i) => {
    const p = bone.parentId === null ? undefined : index.get(bone.parentId);
    const [position, quaternion, scale] = [new Vector3(), new Quaternion(), new Vector3()];
    toMatrix4(p !== undefined && p < i ? mul(invert(rest[p]) ?? IDENTITY, rest[i]) : rest[i]).decompose(position, quaternion, scale);
    return { position: position.toArray().map(clean) as Vec3, rotation: [quaternion.x, quaternion.y, quaternion.z, quaternion.w].map(clean) as [number, number, number, number] };
  });
}

const toMatrix4 = (m: Mat): Matrix4 => new Matrix4().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);

/** Without the noise of a decomposition: numbers within 1e-12 of 0 are 0, and scales within 1e-12 of a whole number are that. */
const clean = (v: number): number => (Math.abs(v) < 1e-12 ? 0 : v);
const cleanScale = (v: number): number => (Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v);

/** Writes translation, rotation and scale of a matrix (row-major 3x4) into a node. A shear is lost; bones cannot have one. */
function writeMatrix(node: Json, m: Mat): void {
  const [position, quaternion, scale] = [new Vector3(), new Quaternion(), new Vector3()];
  toMatrix4(m).decompose(position, quaternion, scale);
  if (position.toArray().some((v) => clean(v) !== 0)) node.translation = position.toArray().map(clean);
  if ([quaternion.x, quaternion.y, quaternion.z].some((v) => clean(v) !== 0)) node.rotation = [quaternion.x, quaternion.y, quaternion.z, quaternion.w].map(clean);
  if (scale.toArray().some((v) => cleanScale(v) !== 1)) node.scale = scale.toArray().map(cleanScale);
}

/** The faces turned round: the first corner stays, the rest is reversed (UVs follow). */
function reversed(mesh: PolyMesh): PolyMesh {
  const faces = mesh.faces.map((face) => [face[0], ...face.slice(1).reverse()]);
  const uvs = mesh.uvs?.map((uv) => {
    const out = [uv[0], uv[1]];
    for (let c = uv.length / 2 - 1; c >= 1; c--) out.push(uv[c * 2], uv[c * 2 + 1]);
    return out;
  });
  return { ...mesh, faces, ...(uvs ? { uvs } : {}) };
}

/**
 * The four strongest joints of every vertex. Joints are numbered like `jointOfBone` says, `extra` is the number of the
 * armature node, which gets what the bones do not move (all of a vertex without weights).
 */
function vertexSkin(mesh: PolyMesh, jointOfBone: ReadonlyMap<string, number>, extra: number): { skin: SkinVertices; usesExtra: boolean } {
  const count = mesh.positions.length / 3;
  const joints = new Uint16Array(count * 4);
  const weights = new Float32Array(count * 4);
  const given = mesh.weights && mesh.weights.vertices.length === count ? mesh.weights : null;
  let usesExtra = false;
  for (let v = 0; v < count; v++) {
    const share = new Map<number, number>();
    let sum = 0;
    const list = given?.vertices[v] ?? [];
    for (let k = 0; k + 1 < list.length; k += 2) {
      const joint = jointOfBone.get(given!.bones[list[k]]);
      if (joint === undefined || !(list[k + 1] > 0)) continue;
      share.set(joint, (share.get(joint) ?? 0) + list[k + 1]);
      sum += list[k + 1];
    }
    if (share.size === 0) share.set(extra, 1);
    else if (1 - sum > 1e-12) share.set(extra, 1 - sum);
    if (share.has(extra)) usesExtra = true;
    const best = [...share].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4);
    const total = best.reduce((t, [, w]) => t + w, 0);
    best.forEach(([joint, w], i) => {
      joints[v * 4 + i] = joint;
      weights[v * 4 + i] = w / total;
    });
  }
  return { skin: { joints, weights }, usesExtra };
}

/**
 * Finds the skinned objects among `items` and replaces their items by the REST mesh in armature space with joints and
 * weights, and collects what cannot be written. Null if the document has no armature. Objects bound to a disabled or
 * missing armature are not skinned; they stay as `collectItems` made them (in their static pose).
 */
export function planSkins(source: DocState, state: DocState, items: readonly ExportItem[], animations: readonly Animation[], ids: readonly string[] | undefined, warnings: string[]): { items: ExportItem[]; options: SkinOptions } | null {
  const only = ids ? new Set(ids) : null;
  if (!source.order.some((id) => source.objects[id]?.armature)) return null;
  const objects = new Map<string, SkinnedObject>();
  const armatures: string[] = [];
  const extra = new Set<string>();
  const deforming = new Map<string, Map<string, number>>();
  const out = items.map((item): ExportItem => {
    const obj = state.objects[item.id];
    if (!obj?.skin || obj.cuboid || obj.asset || obj.instances) return item;
    const armatureObject = skinnedBy(state, obj);
    const armatureId = armatureObject?.id;
    if (!armatureObject || armatureId === undefined || !own(source.objects, armatureId)?.armature) return item;
    const arm = transformMatrix(armatureObject.transform);
    if (!(Math.abs(arm.determinant()) > 1e-12)) {
      warnings.push(`"${obj.name}": its armature "${armatureObject.name}" has a scale of 0, so the mesh was written in its static pose without a skin.`);
      return item;
    }
    // The rest mesh in the space of the armature: armature^-1 * object.
    // Nothing turns the faces of a skinned mesh inside out in a file: the winding follows the object alone (bakeMesh also
    // reverses it where armature^-1 * object mirrors, which is the armature's mirroring, not the mesh's).
    const object = transformMatrix(item.transform);
    const toArmature = arm.clone().invert().multiply(object);
    let mesh = bakeMesh(evaluateObject(state, item.id).mesh, toArmature);
    if (toArmature.determinant() < 0 !== object.determinant() < 0) mesh = reversed(mesh);
    let jointOfBone = deforming.get(armatureId);
    if (!jointOfBone) {
      jointOfBone = new Map(armatureObject.armature.bones.filter((b) => b.deform !== false).map((b, i) => [b.id, i]));
      deforming.set(armatureId, jointOfBone);
      armatures.push(armatureId);
    }
    const { skin, usesExtra } = vertexSkin(mesh, jointOfBone, jointOfBone.size);
    if (usesExtra || jointOfBone.size === 0) extra.add(armatureId);
    objects.set(item.id, { armatureId, skin: armatures.indexOf(armatureId) });
    return { ...item, mesh, transform: UNIT, skin };
  });

  // What the file cannot say.
  const moved = new Set<string>();
  for (const id of objects.keys()) {
    const kinds = animations.some((animation) => {
      const track = own(animation.tracks, id);
      return track !== undefined && (track.position?.length || track.rotation?.length || track.scale?.length || track.visible?.length);
    });
    if (kinds) moved.add(state.objects[id].name);
  }
  if (moved.size > 0) warnings.push(`The keys of the skinned mesh(es) ${[...moved].slice(0, 5).map((n) => `"${n}"`).join(', ')} (movement, scale, visibility) are not exported for the mesh: a skinned mesh follows its armature, whose own animation is written.`);
  const attached = source.order.filter((id) => source.objects[id].parentBone !== undefined && source.objects[id].visible && (!only || only.has(id)));
  if (attached.length > 0) {
    warnings.push(`Objects attached to a bone (${attached.slice(0, 5).map((id) => `"${source.objects[id].name}"`).join(', ')}) are written below their armature at their place in the static pose; they do not follow the bone.`);
  }
  for (const id of armatures) {
    if (!isUniformScale(source.objects[id].transform.scale)) {
      warnings.push(`The armature "${source.objects[id].name}" has a scale that is not uniform: the skin is written correctly, but objects below it may look sheared in other applications.`);
    }
  }
  return { items: out, options: { objects, armatures, extra, warnings } };
}

/** What `addRigNodes` needs of the node plan. */
interface RigHost {
  objects: ReadonlyMap<string, ObjectNode>;
  add(name: string, node: Json, note?: TesselNode): number;
  attach(parent: number | null, child: number): void;
  /** Receives the node of every bone (by bone id) of every armature that has a node. */
  boneNodes: Map<string, ReadonlyMap<string, number>>;
}

/**
 * Adds the bone nodes below every armature node of the plan and returns the skins of the armatures that deform meshes.
 * A bone node's transform is `rest(parent)^-1 * rest * pose`: its own rest pose and the pose of the document are
 * exactly what the node says, so a loader multiplies the same matrices as core/rig/pose.ts.
 */
export function addRigNodes(options: SkinOptions, source: DocState, host: RigHost): SkinNodes[] {
  const skins = new Map<string, SkinNodes>();
  for (const [id, on] of host.objects) {
    const obj = source.objects[id];
    if (!obj.armature) continue;
    const { bones, pose } = obj.armature;
    const index = boneIndex(obj.armature);
    const rest = bones.map(restMatrix);
    const nodeOf: number[] = [];
    bones.forEach((bone, i) => {
      const p = bone.parentId === null ? undefined : index.get(bone.parentId);
      const above = p !== undefined && p < i ? p : undefined;
      const offset = poseMatrix(pose && Object.hasOwn(pose, bone.id) ? pose[bone.id] : undefined);
      const posed = mul(rest[i], offset);
      const node: Json = {};
      writeMatrix(node, above === undefined ? posed : mul(invert(rest[above]) ?? IDENTITY, posed));
      const note: TesselNode = {
        bone: { position: [...bone.position], rotation: [...bone.rotation], length: bone.length, ...(bone.connected ? { connected: true as const } : {}), ...(bone.deform === false ? { deform: false as const } : {}) },
      };
      const at = host.add(bone.name, node, note);
      nodeOf.push(at);
      host.attach(above === undefined ? on.node : nodeOf[above], at);
    });
    // Every armature with a node has its bones animated, whether a written mesh is skinned to it or not.
    host.boneNodes.set(id, new Map(bones.map((bone, i) => [bone.id, nodeOf[i]])));
    if (!options.armatures.includes(id)) continue;
    // The joints: deforming bones, and the armature node for what no bone moves.
    const deform = bones.map((_, i) => i).filter((i) => bones[i].deform !== false);
    const extra = options.extra.has(id);
    const joints = [...deform.map((i) => nodeOf[i]), ...(extra ? [on.node] : [])];
    const inverse = new Float32Array(joints.length * 16);
    deform.forEach((i, k) => inverse.set(toMatrix4(invert(rest[i]) ?? IDENTITY).elements, k * 16));
    if (extra) inverse.set(new Matrix4().elements, deform.length * 16);
    skins.set(id, { armatureId: id, name: obj.name, node: on.node, joints, extra: extra ? deform.length : -1, inverse });
    // A posed bone with a scale that is not uniform and children: engines multiply real matrices, but some tools decompose them.
    const sheared = bones.filter((bone) => bones.some((b) => b.parentId === bone.id) && !isUniformScale(pose?.[bone.id]?.scale ?? [1, 1, 1]));
    if (sheared.length > 0) {
      options.warnings.push(`The bones ${sheared.slice(0, 5).map((b) => `"${b.name}"`).join(', ')} of "${obj.name}" are posed with a scale that is not uniform and have bones below them: that chain can shear, and tools that cannot shear show it differently.`);
    }
  }
  return options.armatures.map((id) => {
    const skin = skins.get(id);
    if (!skin) throw new Error(`The armature "${source.objects[id]?.name ?? id}" has no node, so its skin cannot be written`);
    return skin;
  });
}
