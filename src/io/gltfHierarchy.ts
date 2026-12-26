// Reading the nodes of a glTF file as objects with parents, the counterpart of gltfNodes.ts: a node with a mesh
// becomes an object, a node without one an empty, and nodes below a node its children. Files written by Tessel say in
// `extras.tessel` which nodes are groups, which only carry the mesh of the node above, and what else a node cannot hold.
import { Euler, Matrix4, Quaternion, Vector3, type Mesh, type Object3D } from 'three';
import { emptyDisplays, type EmptyDisplay, type ImportHierarchy, type ImportedScene, type Transform, type Vec3 } from '../core/types';
import type { Rig, RigArmature } from './gltfSkinRead';
import { decomposeMatrix, roundedTransform, type TreeWalk } from './threeImport';
import { transformMatrix } from './scene';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;
type ImportedObject = ImportedScene['objects'][number];

const list = (value: unknown): Json[] => (Array.isArray(value) ? value : []);

/** Whether the nodes of the file become objects with parents (true) or groups. */
export function readsObjects(json: Json, hierarchy: ImportHierarchy = 'auto'): boolean {
  if (hierarchy !== 'auto') return hierarchy === 'objects';
  if (json.asset?.extras?.tessel?.hierarchy === true || list(json.skins).length > 0 || list(json.animations).length > 0) return true;
  // Other programs may drop what is noted on the file, but keep the notes on nodes. Changed names say nothing about parents.
  return list(json.nodes).some((node) => {
    const note = node?.extras?.tessel;
    return typeof note === 'object' && note !== null && ['kind', 'empty', 'scale', 'showScale', 'inheritScale', 'group', 'armature', 'bone', 'skinMesh'].some((key) => key in note);
  });
}

/** The name in the document of a node whose written name had to be changed, unless another application renamed it since. */
export function notedName(node: Json | undefined): string {
  const { name, kind } = node?.extras?.tessel ?? {};
  if (typeof name !== 'string' || typeof node?.name !== 'string' || !node.name.startsWith(name)) return '';
  // Only what the exporter adds, see `TesselNode`.
  return (kind === 'mesh' ? /^_mesh(_\d+)?$/ : /^(_\d+)?$/).test(node.name.slice(name.length)) ? name : '';
}

const DEFAULT_EMPTY: EmptyDisplay = { display: 'axes', size: 1 };
const sign = (s: Vec3): Vec3 => [s[0] < 0 ? -1 : 1, s[1] < 0 ? -1 : 1, s[2] < 0 ? -1 : 1];
const times = (a: Vec3, b: Vec3): Vec3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const isFinite3 = (...vectors: readonly Vec3[]) => vectors.every((v) => v.every(Number.isFinite));
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/**
 * The matrix as position / rotation / scale with the given signs of the scale, or null if it has no such form (shear,
 * a scale of 0, numbers beyond the range). A mirroring matrix does not say which axes are mirrored; the scales of the nodes do.
 */
export function signedTransform(matrix: Matrix4, signs: Vec3): Transform | null {
  const e = matrix.elements;
  const axes = [0, 4, 8].map((i) => new Vector3(e[i], e[i + 1], e[i + 2]));
  const lengths = axes.map((axis) => axis.length());
  // The length of a huge axis is Infinity, that of a tiny one 0.
  if (!e.every(Number.isFinite) || !lengths.every((length) => length > 0 && length < Infinity)) return null;
  axes.forEach((axis, i) => axis.divideScalar(lengths[i]).multiplyScalar(signs[i]));
  const [x, y, z] = axes;
  if (Math.max(Math.abs(x.dot(y)), Math.abs(x.dot(z)), Math.abs(y.dot(z))) > 1e-6 || x.clone().cross(y).dot(z) < 0) return null;
  const rotation = new Euler().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z), 'XYZ');
  return roundedTransform(new Vector3(e[12], e[13], e[14]), rotation, new Vector3(...times(lengths as unknown as Vec3, signs)));
}

/** The closest transform of a matrix that has none. */
export function closestTransform(matrix: Matrix4): Transform {
  const [position, quaternion, scale] = [new Vector3(), new Quaternion(), new Vector3()];
  matrix.decompose(position, quaternion, scale);
  const closest = roundedTransform(position, new Euler().setFromQuaternion(quaternion, 'XYZ'), scale);
  const at: Vec3 = isFinite3(closest.position) ? closest.position : [0, 0, 0];
  return isFinite3(closest.rotation, closest.scale) ? { ...closest, position: at } : { position: at, rotation: [0, 0, 0], scale: [1, 1, 1] };
}

/** Walks the tree of a glTF file (see `convertTree`) and adds an object for every node, linked by `key` and `parentKey`. */
export function walkObjects(json: Json, indexOf: (node: Object3D) => number | undefined, rig: Rig | null = null) {
  const nodes = list(json.nodes);
  const joints = new Set(list(json.skins).flatMap((skin) => list(skin?.joints) as unknown as number[]));
  const defOf = (node: Object3D): Json => nodes[indexOf(node) ?? -1] ?? {};
  const noteOf = (node: Object3D): Json => {
    const note = defOf(node).extras?.tessel;
    return typeof note === 'object' && note !== null ? note : {};
  };

  return ({ root, objects, groups, addMesh, isMesh, nameOf }: TreeWalk) => {
    /** The nodes of the file below a node; three adds objects of its own for the primitives of a mesh with several. */
    const below = (node: Object3D) => node.children.filter((child) => indexOf(child) !== undefined);
    const primitives = (node: Object3D) => node.children.filter((child): child is Mesh => indexOf(child) === undefined && isMesh(child));

    // Bones, cameras and lights are not imported (a warning says so), nor nodes that only hold such.
    const skipped = new Map<Object3D, boolean>();
    const skip = (node: Object3D): boolean => {
      const children = below(node).map(skip);
      const def = defOf(node);
      const unread = joints.has(indexOf(node)!) || rig?.boneNodes.has(node) || def.camera !== undefined || def.extensions?.KHR_lights_punctual !== undefined;
      const result = !isMesh(node) && primitives(node).length === 0 && !noteOf(node).empty && !rig?.armatureAt.has(node) && (unread || children.length > 0) && children.every(Boolean);
      skipped.set(node, result);
      return result;
    };
    below(root).forEach(skip);

    // Groups first, because a child can name one that comes later.
    const groupOfNode = new Map<Object3D, number>();
    const groupOfPath = new Map<string, number>();
    const addGroup = (path: string[], parent: number | null) => {
      const index = groups.push({ name: path[path.length - 1], parent }) - 1;
      if (!groupOfPath.has(JSON.stringify(path))) groupOfPath.set(JSON.stringify(path), index);
      return index;
    };
    const visitGroups = (node: Object3D, path: string[], parent: number | null) => {
      for (const child of below(node)) {
        // A mesh there is worth more than the group.
        if (noteOf(child).kind !== 'group' || isMesh(child) || primitives(child).length > 0) continue;
        const own = [...path, nameOf(child)];
        const index = addGroup(own, parent);
        groupOfNode.set(child, index);
        visitGroups(child, own, index);
      }
    };
    visitGroups(root, [], null);
    /** The group a child names: null for none, undefined for that of its parent. */
    const notedGroup = (path: unknown): number | null | undefined => {
      if (path === null) return null;
      if (!Array.isArray(path) || path.length === 0 || !path.every((name) => typeof name === 'string' && name !== '')) return undefined;
      let group: number | null = null;
      for (let n = 1; n <= path.length; n++) group = groupOfPath.get(JSON.stringify(path.slice(0, n))) ?? addGroup(path.slice(0, n), group);
      return group;
    };

    /** The scale of a node as its object has it: a hidden object is written with a scale of 0 and notes the one it has when shown. */
    const shownScale = (node: Object3D): Vec3 | null => {
      const shown = noteOf(node).showScale;
      return isVec3(shown) && shown.every((v) => v !== 0) ? shown : null;
    };
    const scaleOf = (node: Object3D): Vec3 => shownScale(node) ?? (node.scale.toArray() as unknown as Vec3);
    const matrixOf = (node: Object3D): Matrix4 => {
      const shown = shownScale(node);
      if (!shown) return node.matrixWorld;
      const local = new Matrix4().compose(node.position, node.quaternion, new Vector3(...shown));
      return node.parent ? node.parent.matrixWorld.clone().multiply(local) : local;
    };

    const placeOf = (node: Object3D, signs: Vec3) => {
      const matrix = matrixOf(node);
      const transform = signedTransform(matrix, signs);
      if (transform) return { transform, bake: null };
      // No transform form: baked into the vertices, but about the origin of the node, which is where it turns.
      const { position } = closestTransform(matrix);
      return { transform: { position, rotation: [0, 0, 0], scale: [1, 1, 1] } as Transform, bake: matrix.clone().setPosition(0, 0, 0) };
    };

    let keys = 0;
    const link = (object: ImportedObject, parent: ImportedObject | null) => {
      object.key ??= String(keys++);
      if (parent) object.parentKey = parent.key;
      return object;
    };

    // --- Armatures and skinned meshes (gltfSkinRead.ts) -------------------------------------------------------------
    const armatureObjects = new Map<RigArmature, ImportedObject>();
    const makeArmature = (arm: RigArmature, name: string, group: number | null, parent: ImportedObject | null): ImportedObject => {
      const object = link({ name, mesh: { positions: [], faces: [] }, transform: arm.transform, smooth: false, material: null, group, key: arm.key, armature: arm.armature }, parent);
      objects.push(object);
      armatureObjects.set(arm, object);
      return object;
    };
    // An armature without a node of its own stands at the top.
    for (const arm of rig?.armatures ?? []) if (!arm.frame) makeArmature(arm, arm.name, null, null);
    /** Mesh nodes that the hierarchy node of a skinned object with children names: they are read together with it. */
    const consumed = new Set<Object3D>();
    for (const node of rig?.nodeByIndex.values() ?? []) {
      const target = Number.isInteger(noteOf(node).skinMesh) ? rig!.nodeByIndex.get(noteOf(node).skinMesh) : undefined;
      if (target && nodes[noteOf(node).skinMesh]?.skin !== undefined) consumed.add(target);
    }
    /** The armature that deforms a mesh node, if the file binds it to one. */
    const armatureOf = (source: Object3D): RigArmature | undefined => (typeof defOf(source).skin === 'number' ? rig?.skins.get(defOf(source).skin)?.armature : undefined);
    /**
     * The place of a skinned mesh: the vertices are in the space of the inverse bind matrices, which is that of the
     * armature, so the object stands where the armature node does (or at the node above the mesh, which our own files
     * keep for objects with children), and the difference to that transform is baked into the vertices.
     */
    const skinPlace = (arm: RigArmature, base: Matrix4) => {
      // glTF does not turn the faces of a skinned mesh inside out under a mirrored frame, the editor does for a mirrored object.
      if (base.determinant() < 0 && !rig!.notes.some((n) => n.startsWith('A skeleton is mirrored'))) {
        rig!.notes.push('A skeleton is mirrored (negative scale): its skinned meshes may show their faces inside out');
      }
      const transform = decomposeMatrix(base) ?? closestTransform(base);
      const bake = transformMatrix(transform).invert().multiply(arm.frameMatrix);
      return { transform, bake: bake.elements.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9) ? null : bake };
    };

    const visit = (node: Object3D, parent: ImportedObject | null, parentGroup: number | null, parentSigns: Vec3) => {
      if (skipped.get(node) || consumed.has(node)) return;
      const signs = times(parentSigns, sign(scaleOf(node)));
      const group = parent ? undefined : groupOfNode.get(node);
      if (group !== undefined) {
        for (const child of below(node)) visit(child, null, group, signs);
        return;
      }
      // A bone is no object: what hangs on it hangs on its armature and stays where it is.
      const boneOf = rig?.boneNodes.get(node);
      if (boneOf && !isMesh(node) && primitives(node).length === 0) {
        rig!.attached.push(nameOf(node));
        for (const child of below(node)) visit(child, armatureObjects.get(boneOf) ?? null, parentGroup, signs);
        return;
      }
      const note = noteOf(node);
      const named = parent || Array.isArray(note.group) ? notedGroup(note.group) : undefined;
      const ownGroup = named === undefined ? parentGroup : named;
      const host = Number.isInteger(note.skinMesh) ? rig?.nodeByIndex.get(note.skinMesh) : undefined;
      const source = host && consumed.has(host) ? host : node;
      const parts = primitives(source);
      const inner = isMesh(source) || parts.length > 0 ? undefined : below(source).find((child) => noteOf(child).kind === 'mesh' && isMesh(child) && below(child).length === 0);
      const mesh = isMesh(source) ? source : inner;
      const skinArmature = mesh || parts.length > 0 ? armatureOf(source) : undefined;
      const skinPlaced = skinArmature ? skinPlace(skinArmature, source === node ? skinArmature.frameMatrix : node.matrixWorld) : undefined;
      const meshParent = skinArmature ? (armatureObjects.get(skinArmature) ?? parent) : parent;

      let object: ImportedObject | undefined;
      if (mesh) {
        const added = addMesh(mesh as Mesh, ownGroup, skinPlaced ?? placeOf(mesh, inner ? times(signs, sign(scaleOf(inner))) : signs));
        added.forEach((one, i) => link(one, i === 0 ? meshParent : added[0]));
        object = added[0];
        if (object) object.name = nameOf(node);
      }
      if (!object) {
        const arm = rig?.armatureAt.get(node);
        if (arm) object = makeArmature(arm, nameOf(node), ownGroup, parent);
      }
      if (!object) {
        const transform = signedTransform(node.matrixWorld, signs) ?? closestTransform(node.matrixWorld);
        const noted = isVec3(note.scale) ? times(transform.scale, note.scale) : transform.scale;
        const { display, size } = note.empty ?? {};
        const empty = emptyDisplays.includes(display) && Number.isFinite(size) && size > 0 ? { display, size } : DEFAULT_EMPTY;
        object = link(
          {
            name: nameOf(node),
            mesh: { positions: [], faces: [] },
            transform: isFinite3(noted) ? { ...transform, scale: noted } : transform,
            smooth: false,
            material: null,
            group: ownGroup,
            empty,
          },
          parent,
        );
        objects.push(object);
      }
      if (parent && note.inheritScale === false) object.inheritScale = false;
      for (const part of parts) for (const one of addMesh(part, ownGroup, skinPlaced ?? placeOf(part, signs))) link(one, object);
      for (const child of below(node)) if (child !== inner) visit(child, object, ownGroup, signs);
    };
    for (const node of below(root)) visit(node, null, null, [1, 1, 1]);
  };
}
