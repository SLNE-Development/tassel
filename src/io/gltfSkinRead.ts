// Skins in glTF files, reading: armatures, bones, pose and weights, the counterpart of gltfSkin.ts.
//
// A skin names joints (nodes) and their inverse bind matrices (IBM). The inverse of an IBM is where the joint stood when
// the mesh was bound, in the space of the mesh vertices, so it is the REST pose of the bone. The nodes say where the
// joints stand now; what differs from the rest pose is the static pose.
//
//   armature object   the node the root joints hang on (its world matrix F), times a scale that all IBMs have in common
//                     (many files have 0.01 there); a file without such a node gets a new armature object
//   rest(bone)        the inverse of its IBM without that scale; our own files note it exactly in `extras.tessel.bone`
//   pose(bone)        rest^-1 * rest(parent) * matrix(parent)^-1 * matrix(bone), matrix(bone) = armature^-1 * world(node)
//   skinned mesh      an object at F with the vertices as they are, parented to the armature object: the vertices of a
//                     skinned mesh are in the space of the IBMs, which is the armature space
//
// Several skins over the same joints become one armature. Bones that no skin names (they do not deform) come from the
// notes of our own files. What position and rotation cannot hold (a shear in a joint, a scale that differs between joints)
// is warned about.
import { Euler, Matrix4, Quaternion, Vector3, type BufferAttribute, type BufferGeometry, type InterleavedBufferAttribute, type Object3D } from 'three';
import { MAX_INFLUENCES } from '../core/mesh/attributes';
import { normalizeWeights, packInfluences } from '../core/rig/weights';
import { newId, uniqueName } from '../core/state';
import type { Armature, Bone, BonePose, Transform, Vec3 } from '../core/types';
import { closestTransform, notedName } from './gltfHierarchy';
import { decomposeMatrix, roundedTransform } from './threeImport';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;
type Attribute = BufferAttribute | InterleavedBufferAttribute;

const list = (value: unknown): Json[] => (Array.isArray(value) ? value : []);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/** One armature of a file, as the importer builds it. */
export interface RigArmature {
  /** What the objects of the import call it (`parentKey`, `skinKey`). */
  key: string;
  name: string;
  /** The node that becomes the armature object; null = a new object. */
  frame: Object3D | null;
  /** The world matrix of the frame (the identity for a new object), without the scale the IBMs have in common. */
  frameMatrix: Matrix4;
  transform: Transform;
  armature: Armature;
}

/** A skin of the file and the bone of each of its joints (null: no bone, e.g. the armature node as an extra joint). */
export interface RigSkin {
  armature: RigArmature;
  boneOfJoint: (string | null)[];
  /** The joint that is the armature node of our own files: it is meant to be no bone. */
  armatureJoint: number;
}

export interface Rig {
  armatures: RigArmature[];
  /** The frame node of an armature. */
  armatureAt: Map<Object3D, RigArmature>;
  /** Every node that became a bone. */
  boneNodes: Map<Object3D, RigArmature>;
  /** By index of the skin in the file. */
  skins: Map<number, RigSkin>;
  /** The node with this index of the file. */
  nodeByIndex: Map<number, Object3D>;
  /** Names of the nodes below bones that were not imported as objects of their own bones: they hang on the armature now. Filled while the tree is walked. */
  attached: string[];
  /** Warnings found while the tree is walked. */
  notes: string[];
}

/** The note `extras.tessel` of a node. */
const noteOf = (node: Json | undefined): Json => (typeof node?.extras?.tessel === 'object' && node.extras.tessel !== null ? node.extras.tessel : {});

/** The 4x4 matrices of an accessor of type MAT4 and floats, or null. */
function readMatrices(json: Json, viewBytes: (index: unknown) => Uint8Array | null, accessorIndex: unknown, count: number): Matrix4[] | null {
  const accessor = typeof accessorIndex === 'number' ? list(json.accessors)[accessorIndex] : undefined;
  if (!accessor || accessor.type !== 'MAT4' || accessor.componentType !== 5126 || accessor.sparse || accessor.bufferView === undefined) return null;
  const bytes = viewBytes(accessor.bufferView);
  if (!bytes) return null;
  const stride = list(json.bufferViews)[accessor.bufferView]?.byteStride ?? 64;
  const offset = accessor.byteOffset ?? 0;
  const n = Math.min(count, accessor.count ?? 0);
  if (n <= 0 || offset + (n - 1) * stride + 64 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: n }, (_, i) => new Matrix4().fromArray(Array.from({ length: 16 }, (_, k) => view.getFloat32(offset + i * stride + k * 4, true))));
}

const same = (a: Matrix4, b: Matrix4, tolerance: number): boolean => a.elements.every((v, i) => Math.abs(v - b.elements[i]) <= tolerance * (1 + Math.abs(b.elements[i])));

const matrixOfTransform = (position: Vec3, rotation: Vec3): Matrix4 =>
  new Matrix4().compose(new Vector3(...position), new Quaternion().setFromEuler(new Euler(...(rotation.map((d) => (d * Math.PI) / 180) as Vec3), 'XYZ')), new Vector3(1, 1, 1));

/** A pose without the noise of the calculation, or undefined when it is the rest pose. */
function tidyPose(matrix: Matrix4): { pose: BonePose | undefined; sheared: boolean } {
  const [position, quaternion, scale] = [new Vector3(), new Quaternion(), new Vector3()];
  matrix.decompose(position, quaternion, scale);
  const sheared = !same(new Matrix4().compose(position, quaternion, scale), matrix, 1e-5);
  const t = roundedTransform(position, new Euler().setFromQuaternion(quaternion, 'XYZ'), scale);
  const pose: { position?: Vec3; rotation?: Vec3; scale?: Vec3 } = {};
  if (t.position.some((v) => Math.abs(v) > 1e-6)) pose.position = t.position;
  if (t.rotation.some((v) => Math.abs(v) > 1e-4)) pose.rotation = t.rotation;
  if (t.scale.some((v) => Math.abs(v - 1) > 1e-6)) pose.scale = t.scale;
  return { pose: Object.keys(pose).length > 0 ? pose : undefined, sheared };
}

/**
 * Reads the skins of the file as armatures, or null if it has none. `root` is the loaded scene (its matrices are up to
 * date), `indexOf` the node a loaded object came from, `viewBytes` the data of a buffer view.
 */
export function readRig(json: Json, root: Object3D, indexOf: (node: Object3D) => number | undefined, viewBytes: (index: unknown) => Uint8Array | null, warnings: string[]): Rig | null {
  const nodes = list(json.nodes);
  const skins = list(json.skins);
  const nodeByIndex = new Map<number, Object3D>();
  const order: number[] = [];
  const parentIndex = new Map<number, number>();
  const collect = (node: Object3D, parent: number | undefined) => {
    const index = indexOf(node);
    if (index !== undefined) {
      nodeByIndex.set(index, node);
      order.push(index);
      if (parent !== undefined) parentIndex.set(index, parent);
    }
    for (const child of node.children) collect(child, index ?? parent);
  };
  for (const child of root.children) collect(child, undefined);
  const hasNote = (index: number) => typeof noteOf(nodes[index]).bone === 'object' && noteOf(nodes[index]).bone !== null;
  if (skins.length === 0 && !order.some((i) => noteOf(nodes[i]).armature === true)) return null;

  // --- The skins: joints, inverse bind matrices, and which joint is the armature node of our own files ---------------
  interface SkinData {
    index: number;
    joints: (number | undefined)[];
    inverse: (Matrix4 | undefined)[];
    skip: number | undefined;
  }
  const data: SkinData[] = [];
  skins.forEach((skin, index) => {
    const joints = list(skin?.joints).map((j) => (typeof j === 'number' && nodeByIndex.has(j) ? j : undefined)) as (number | undefined)[];
    if (!joints.some((j) => j !== undefined)) {
      warnings.push(`Skipped skin ${skin?.name ?? `#${index}`}: its joints are not part of the scene, so the meshes stay in their bind pose`);
      return;
    }
    const read = skin.inverseBindMatrices === undefined ? null : readMatrices(json, viewBytes, skin.inverseBindMatrices, joints.length);
    // Without matrices they are the identity (glTF). Matrices that are unreadable or too few: the joints stand at their bind pose now.
    const inverse = joints.map((joint, j): Matrix4 | undefined => {
      if (skin.inverseBindMatrices === undefined) return new Matrix4();
      return read?.[j] ?? (joint === undefined ? undefined : nodeByIndex.get(joint)!.matrixWorld.clone().invert());
    });
    if (skin.inverseBindMatrices !== undefined && (!read || read.length < joints.length)) {
      warnings.push(`The inverse bind matrices of skin ${skin?.name ?? `#${index}`} could not be read completely (float matrices for every joint are needed), so those joints are taken to stand at their bind pose`);
    }
    const marked = noteOf(skin).armatureJoint;
    data.push({ index, joints, inverse, skip: typeof marked === 'number' && joints[marked] !== undefined ? joints[marked] : undefined });
  });

  // Skins that share a joint are one armature.
  const group = data.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
  const owner = new Map<number, number>();
  data.forEach((d, i) => {
    for (const j of d.joints) {
      if (j === undefined || j === d.skip) continue;
      const known = owner.get(j);
      if (known === undefined) owner.set(j, i);
      else group[find(i)] = find(known);
    }
  });
  const groups = new Map<number, SkinData[]>();
  data.forEach((d, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), d]));

  const rig: Rig = { armatures: [], armatureAt: new Map(), boneNodes: new Map(), skins: new Map(), nodeByIndex, attached: [], notes: [] };
  const claimed = new Set<number>();
  /** The joints of every group, to decide where the armature node of another one is. */
  const members = [...groups.values()];

  const build = (datas: SkinData[], frameNote: number | undefined) => {
    const skipped = new Set(datas.flatMap((d) => (d.skip === undefined ? [] : [d.skip])));
    const joints = new Set<number>();
    for (const d of datas) for (const j of d.joints) if (j !== undefined && !skipped.has(j)) joints.add(j);
    const bind = new Map<number, Matrix4>();
    for (const d of datas) {
      d.joints.forEach((j, p) => {
        const g = d.inverse[p]?.clone().invert();
        if (j === undefined || !g || skipped.has(j)) return;
        const known = bind.get(j);
        if (known && !same(known, g, 1e-4)) warnings.push(`Two skins bind the joint "${nodes[j]?.name ?? j}" differently; the first one is used`);
        else if (!known) bind.set(j, g);
      });
    }
    const ancestorIn = (set: ReadonlySet<number>, index: number): number | undefined => {
      for (let at = parentIndex.get(index); at !== undefined; at = parentIndex.get(at)) if (set.has(at)) return at;
      return undefined;
    };

    // The frame: the node that the root joints hang on.
    const roots = [...joints].filter((j) => ancestorIn(joints, j) === undefined);
    let frameIndex = frameNote ?? parentIndex.get(roots[0] ?? -1);
    const frameCandidate = (index: number | undefined) => index !== undefined && !claimed.has(index) && nodes[index]?.mesh === undefined && nodes[index]?.skin === undefined;
    if (frameIndex !== undefined && !frameCandidate(frameIndex)) frameIndex = undefined;
    if (frameIndex !== undefined) claimed.add(frameIndex);
    const frame = frameIndex === undefined ? null : (nodeByIndex.get(frameIndex) ?? null);
    const frameMatrix = frame ? frame.matrixWorld.clone() : (nodeByIndex.get(parentIndex.get(roots[0] ?? -1) ?? -1)?.matrixWorld.clone() ?? new Matrix4());
    const frameOf = (j: number) => nodeByIndex.get(parentIndex.get(j) ?? -1)?.matrixWorld ?? new Matrix4();
    if (roots.some((j) => !same(frameOf(j), frameMatrix, 1e-6))) {
      warnings.push('The root joints of a skeleton hang on nodes that are not in the same place; the place of the first one is taken as the place of the armature');
    }

    // The scale that all inverse bind matrices have in common goes to the armature object.
    const scales = [...bind.values()].map((g) => [0, 4, 8].map((i) => Math.hypot(g.elements[i], g.elements[i + 1], g.elements[i + 2])));
    const first = scales[0]?.[0] ?? 1;
    const common = scales.length > 0 && first > 1e-9 && scales.every((s) => s.every((v) => Math.abs(v - first) <= 1e-4 * first));
    // Inverse bind matrices are float32: 0.01 comes back as 100.000002.
    const scale = common && Math.abs(first - 1) > 1e-5 ? Number(first.toPrecision(6)) : 1;
    if (scales.length > 0 && !common && scales.some((s) => s.some((v) => Math.abs(v - 1) > 1e-4))) {
      warnings.push('The inverse bind matrices of a skeleton have scales that differ between joints or axes: position and rotation cannot hold them, so the bones were imported without a scale and the skin may look different');
    }
    const armatureMatrix = frameMatrix.clone().multiply(new Matrix4().makeScale(scale, scale, scale));
    const exact = decomposeMatrix(armatureMatrix);
    const transform = exact ?? closestTransform(armatureMatrix);
    if (!exact) warnings.push('The frame of a skeleton has a shear or mirroring that position, rotation and scale cannot hold; the closest transform was used');
    const armatureInverse = armatureMatrix.clone().invert();

    // The bones: joints, and the bones that our own files note, in the order of the nodes (parents first).
    const bones = new Set(joints);
    for (const index of order) {
      if (bones.has(index) || !hasNote(index) || skipped.has(index)) continue;
      const parent = parentIndex.get(index);
      if (parent !== undefined && (bones.has(parent) || parent === frameIndex)) bones.add(index);
    }
    const listed = order.filter((index) => bones.has(index));

    const arm: RigArmature = { key: `rig${rig.armatures.length}`, name: 'Armature', frame, frameMatrix, transform, armature: { bones: [] } };
    const ids = new Map<number, string>();
    const names: string[] = [];
    for (const index of listed) ids.set(index, newId());
    const rest = new Map<number, Matrix4>();
    const result: Bone[] = [];
    const lengthOf = new Map<number, number>();
    const parentBone = (index: number) => ancestorIn(bones, index);
    for (const index of listed) {
      const def = nodes[index];
      const note = noteOf(def).bone ?? {};
      const g = bind.get(index);
      const measured = g ? new Matrix4().makeScale(1 / scale, 1 / scale, 1 / scale).multiply(g) : undefined;
      const noted = isVec3(note.position) && isVec3(note.rotation) ? matrixOfTransform(note.position, note.rotation) : undefined;
      let position: Vec3;
      let rotation: Vec3;
      let matrix: Matrix4;
      if (noted && (!measured || same(measured, noted, 1e-4))) {
        [position, rotation, matrix] = [note.position, note.rotation, noted];
      } else if (measured) {
        const t = decomposeMatrix(measured) ?? closestTransform(measured);
        [position, rotation, matrix] = [t.position, t.rotation, matrixOfTransform(t.position, t.rotation)];
      } else continue;
      rest.set(index, matrix);
      if (Number.isFinite(note.length) && note.length > 0) lengthOf.set(index, note.length);
      const name = uniqueName(names, notedName(def) || (typeof def?.name === 'string' && def.name) || 'Bone');
      names.push(name);
      const parent = parentBone(index);
      result.push({
        id: ids.get(index)!,
        name,
        parentId: parent === undefined ? null : (ids.get(parent) ?? null),
        position,
        rotation,
        length: lengthOf.get(index) ?? 0,
        ...(note.connected === true ? { connected: true } : {}),
        ...(joints.has(index) || note.deform !== false ? {} : { deform: false }),
      });
    }
    const boneIndices = listed.filter((index) => rest.has(index));

    // Lengths: as noted, else the distance to the first child, else the length of the parent.
    const lengths = result.map((bone) => bone.length);
    result.forEach((bone, i) => {
      if (lengths[i] > 0) return;
      const child = result.find((other) => other.parentId === bone.id);
      const distance = child ? Math.hypot(child.position[0] - bone.position[0], child.position[1] - bone.position[1], child.position[2] - bone.position[2]) : 0;
      if (distance > 1e-9) lengths[i] = distance;
    });
    result.forEach((bone, i) => {
      if (lengths[i] > 0) return;
      const parent = result.findIndex((other) => other.id === bone.parentId);
      lengths[i] = parent >= 0 && lengths[parent] > 0 ? lengths[parent] : 0.1;
    });

    // The pose: what the nodes stand at, relative to the rest pose.
    const posed = new Map<number, Matrix4>();
    for (const index of boneIndices) posed.set(index, armatureInverse.clone().multiply(nodeByIndex.get(index)!.matrixWorld));
    const pose: Record<string, BonePose> = {};
    let sheared = false;
    for (const index of boneIndices) {
      const parent = parentBone(index);
      let local = rest.get(index)!.clone().invert();
      if (parent !== undefined && rest.has(parent)) local = local.multiply(rest.get(parent)!).multiply(posed.get(parent)!.clone().invert());
      const tidy = tidyPose(local.multiply(posed.get(index)!));
      sheared ||= tidy.sheared;
      if (tidy.pose) pose[ids.get(index)!] = tidy.pose;
    }
    if (sheared) warnings.push('Some bones stand in a shear (a scaled bone with turned children) that position, rotation and scale cannot hold; their pose is the closest one');

    arm.armature = { bones: result.map((bone, i) => ({ ...bone, length: lengths[i] })), ...(Object.keys(pose).length > 0 ? { pose } : {}) };
    if (datas.length > 0) arm.name = skins[datas[0].index]?.name || arm.name;
    rig.armatures.push(arm);
    if (frame) rig.armatureAt.set(frame, arm);
    for (const index of boneIndices) rig.boneNodes.set(nodeByIndex.get(index)!, arm);
    // The joint that is the armature node of our own files is no bone: what it moves stays with the armature.
    const valid = new Set(result.map((bone) => bone.id));
    for (const d of datas) {
      rig.skins.set(d.index, {
        armature: arm,
        boneOfJoint: d.joints.map((j) => (j !== undefined && valid.has(ids.get(j) ?? '') ? ids.get(j)! : null)),
        armatureJoint: d.skip === undefined ? -1 : d.joints.indexOf(d.skip),
      });
    }
  };

  members.forEach((datas) => build(datas, datas.map((d) => d.skip).find((s) => s !== undefined)));
  // Armatures of our own files that no skin names (nothing is bound to them).
  for (const index of order) if (noteOf(nodes[index]).armature === true && !claimed.has(index)) build([], index);
  return rig.armatures.length > 0 ? rig : null;
}

// ---------------------------------------------------------------------------------------------------------
// Weights

/** What a loaded geometry says about the influences of its vertices, for the skin the node of the mesh has. */
export interface ReadWeights {
  armatureKey: string;
  bones: string[];
  /** By vertex of the geometry: [index into `bones`, weight, ...]. */
  vertices: number[][];
}

function attributeOf(geometry: BufferGeometry, name: string): Attribute | undefined {
  return geometry.attributes[name] as Attribute | undefined;
}

/**
 * The weights of the vertices of `geometry` for `skin`: JOINTS_0 and JOINTS_1 are read, a vertex keeps its four largest
 * influences. A joint that is no bone (the armature node of our own files) takes its share away; the rest is normalised.
 */
export function readWeights(rig: Rig, skinIndex: number, geometry: BufferGeometry, warnings: string[], name: string): ReadWeights | undefined {
  const skin = rig.skins.get(skinIndex);
  if (!skin) return undefined;
  const count = geometry.attributes.position.count;
  const sets = [
    [attributeOf(geometry, 'skinIndex'), attributeOf(geometry, 'skinWeight')],
    [attributeOf(geometry, 'joints_1'), attributeOf(geometry, 'weights_1')],
  ].filter((pair): pair is [Attribute, Attribute] => pair[0] !== undefined && pair[1] !== undefined);
  const bones: string[] = [];
  const slot = (id: string) => {
    let i = bones.indexOf(id);
    if (i === -1) i = bones.push(id) - 1;
    return i;
  };
  let tooMany = 0;
  let lost = 0;
  const vertices: number[][] = [];
  for (let v = 0; v < count; v++) {
    const pairs: [number, number][] = [];
    let used = 0;
    for (const [joints, weights] of sets) {
      for (let k = 0; k < 4; k++) {
        const weight = [weights.getX(v), weights.getY(v), weights.getZ(v), weights.getW(v)][k];
        if (!(weight > 0)) continue;
        used++;
        const joint = [joints.getX(v), joints.getY(v), joints.getZ(v), joints.getW(v)][k];
        const bone = skin.boneOfJoint[joint];
        if (bone) pairs.push([slot(bone), weight]);
        else if (joint !== skin.armatureJoint) lost++;
      }
    }
    if (used > MAX_INFLUENCES) tooMany++;
    vertices.push(packInfluences(pairs));
  }
  if (tooMany > 0) warnings.push(`"${name}": ${tooMany} vertices have more than ${MAX_INFLUENCES} influences; only the ${MAX_INFLUENCES} largest were kept`);
  if (lost > 0) warnings.push(`"${name}": ${lost} influence(s) point at joints that are no bones (not in the scene, or out of range); they were dropped and the weights of those vertices normalised again`);
  const { weights } = normalizeWeights({ bones, vertices });
  return { armatureKey: skin.armature.key, bones: [...weights.bones], vertices: weights.vertices.map((list) => [...list]) };
}
