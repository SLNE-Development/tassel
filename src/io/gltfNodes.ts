// The nodes of a glTF file: groups, objects, their parents and empties, and names that survive the loaders.
//
// Every object that has a parent or children gets ONE hierarchy node, whatever its geometry became on the way
// here (export.file writes assets and instance sets as pieces with ids of their own, see core/assets/model.ts),
// so the nodes come from the original document and only the meshes from the pieces:
//
//   group nodes (no transform)            only above objects without a parent
//     hierarchy node                      transform relative to the parent's hierarchy node
//       mesh node (`kind: 'mesh'`)        only if the scale must stay out of the hierarchy, see below
//       a node per piece                  assets with several parts, instance sets
//       hierarchy nodes of the children
//
// A document composes parents without a shear (core/hierarchy.ts), nodes multiply matrices. Both agree as long as
// no hierarchy node with something below it has a scale that is not uniform. Such a scale goes to the mesh node (or,
// without a mesh, to `extras.tessel.scale`), and what is below is written relative to the unscaled hierarchy node.
//
// What a node cannot say is noted in `extras.tessel` for our own import (gltfHierarchy.ts), see `TesselNode`.
import { PropertyBinding } from 'three';
import { hasZeroScale, inheritsScale, isUniformScale, localTransform, parentedIds, parentOf } from '../core/hierarchy';
import { own } from '../core/state';
import type { DocState, EmptyDisplay, SceneObject, Transform, Vec3 } from '../core/types';
import { addRigNodes, type SkinNodes, type SkinOptions } from './gltfSkin';
import { transformQuaternion, type ExportItem } from './scene';

type Json = Record<string, unknown>;

/** `extras.tessel` of a node. All fields are optional; other applications ignore them. */
export interface TesselNode {
  /** The name in the document, if it had to change to stay unique. The written one is this one with a number (`_1`), and `_mesh` before it on a mesh node. */
  name?: string;
  /** `group`: a group of the document. `mesh`: the geometry and scale of the object one node up. Absent: an object. */
  kind?: 'group' | 'mesh';
  empty?: EmptyDisplay;
  /** World scale of an object without a mesh whose node is unscaled. */
  scale?: Vec3;
  /** The scale of a mesh node that is written with a scale of 0 because its object is hidden (an animation shows it later): the one it has when shown. */
  showScale?: Vec3;
  inheritScale?: false;
  /** Names of the group of a child and the groups around it, outermost first, if it is not the group of its parent; null = none. */
  group?: string[] | null;
  /** The node of an armature object; its children are the bones (gltfSkin.ts). */
  armature?: true;
  /** A bone: its rest pose in armature space (exact, the inverse bind matrices only hold float32), length and flags. */
  bone?: { position: Vec3; rotation: Vec3; length: number; connected?: true; deform?: false };
  /** On the node of a skinned object that has children: the node (at the root of the scene) that has its mesh. */
  skinMesh?: number;
}

// --- Names ---------------------------------------------------------------------------------------

/** The name of the glTF scene, which three's GLTFLoader gives out before all others. */
export const SCENE_NAME = 'Scene';

/**
 * Names that stay unique in three's GLTFLoader. It removes characters its animation system reserves and numbers
 * repeated names, without checking that the numbered name is free: "A", "A", "A_1" become "A", "A_1", "A_1", and a
 * clip for one of them moves the other. Its counters are a plain object, so names like "constructor" get "_NaN".
 */
export class LoaderNames {
  /** What the loaded objects are called. */
  private readonly taken = new Set([SCENE_NAME]);
  private readonly next = new Map<string, number>();

  private static loaded(name: string): string {
    const clean = PropertyBinding.sanitizeNodeName(name);
    if (clean in {}) return `${clean}_NaN`;
    return clean === SCENE_NAME ? `${clean}_1` : clean;
  }

  private numbered(name: string, free: (candidate: string) => boolean): string {
    for (let n = this.next.get(name) ?? 1; ; n++) {
      const candidate = `${name}_${n}`;
      if (!free(candidate)) continue;
      this.next.set(name, n + 1);
      return candidate;
    }
  }

  private take(name: string): boolean {
    const loaded = LoaderNames.loaded(name);
    if (this.taken.has(loaded)) return false;
    this.taken.add(loaded);
    return true;
  }

  /** The names to write for nodes: unchanged where possible, the first of several equal ones keeps its name. */
  nodes(names: readonly string[]): string[] {
    const kept = names.map((name) => this.take(name));
    return names.map((name, i) => (kept[i] ? name : this.numbered(name, (candidate) => this.take(candidate))));
  }

  /** The name of the mesh that the node `name` (as written) shows. The loader numbers the primitives of a mesh with several. */
  mesh(name: string, primitives: number): string {
    // A single primitive takes over the name of its node.
    if (primitives === 1) return name;
    const takeParts = (mesh: string) => {
      const clean = PropertyBinding.sanitizeNodeName(mesh);
      const start = clean === SCENE_NAME ? 2 : 1;
      const parts = clean in {} ? [`${clean}_NaN`] : Array.from({ length: primitives }, (_, i) => `${clean}_${start + i}`);
      if (mesh !== name) parts.push(clean);
      if (parts.some((part) => this.taken.has(part))) return false;
      for (const part of parts) this.taken.add(part);
      return true;
    };
    return takeParts(name) ? name : this.numbered(name, takeParts);
  }
}

// --- Nodes ---------------------------------------------------------------------------------------

export interface NodeOptions {
  /** Ids of the exported objects (also of pieces); undefined = all. */
  ids?: readonly string[];
  /** Objects that need a hierarchy node of their own although they have neither parent nor children (e.g. to be animated). */
  own?: ReadonlySet<string>;
  /** Objects whose scale must be apart from their hierarchy node whatever it is (e.g. because it is animated). Implies `own`. */
  split?: ReadonlySet<string>;
  /** Objects that are hidden in the document but written because an animation shows them: their mesh nodes get a scale of 0 (the real one goes to `extras.tessel.showScale`). */
  hidden?: ReadonlySet<string>;
  /** Skinned objects and armatures (gltfSkin.ts `planSkins`). */
  skins?: SkinOptions;
}

/** One node of the geometry of an object with several pieces (an asset with several parts, an instance set). */
export interface PieceNode {
  node: number;
  /** The id of the piece in the resolved document (`flattenAssets`). */
  itemId: string;
  /** Position in the list of pieces of the object. */
  part: number;
}

export interface ObjectNode {
  /** Index of the hierarchy node: position and rotation, and the scale unless `split`. */
  node: number;
  /** Index of the node with the mesh: the same one, an inner one, or null if the object has no mesh node of its own. */
  mesh: number | null;
  split: boolean;
  /** The nodes below the hierarchy node that show the geometry of an object with several pieces; empty for any other object. */
  pieces: PieceNode[];
}

export interface NodePlan {
  nodes: Json[];
  roots: number[];
  /** The nodes that show a mesh. `node.mesh` is a placeholder until the mesh is written. `skin`: index into `skins` for a skinned mesh. */
  meshes: { node: Json; parts: ExportItem[]; name: string; skin?: number }[];
  /** One skin per armature that deforms an exported mesh. */
  skins: SkinNodes[];
  /** The node of every bone (by bone id) of every armature that has a node, skinned or not: where bone animation goes (gltfSkin.ts). */
  boneNodes: Map<string, ReadonlyMap<string, number>>;
  /** By id in the original document. Assets and instance sets without a hierarchy node are missing: their pieces stand alone. */
  objects: Map<string, ObjectNode>;
  names: LoaderNames;
  /** The file has parents or empties: the import restores objects instead of groups. */
  hierarchy: boolean;
}

/** The empties to export: visible ones, limited to `ids` if given. */
const exportedEmpties = (source: DocState, ids?: readonly string[]): string[] => {
  const only = ids ? new Set(ids) : null;
  return source.order.filter((id) => source.objects[id]?.empty && source.objects[id].visible && (!only || only.has(id)));
};

/** Whether there is something to write although no object has a face: an empty that is attached to something or has something attached. */
export function hasLinkedEmpties(source: DocState, ids?: readonly string[]): boolean {
  const parents = new Set(parentedIds(source.objects).map((id) => source.objects[id].parentId));
  return exportedEmpties(source, ids).some((id) => parents.has(id) || parentOf(source, id) !== null);
}

const UNIT: Vec3 = [1, 1, 1];

function writeTransform(node: Json, transform: Transform) {
  const { position, scale } = transform;
  const q = transformQuaternion(transform);
  if (position.some((v) => v !== 0)) node.translation = [...position];
  if (q.x !== 0 || q.y !== 0 || q.z !== 0) node.rotation = [q.x, q.y, q.z, q.w];
  if (scale.some((v) => v !== 1)) node.scale = [...scale];
}

/**
 * Plans the nodes of `items`, which `state` (the document with its assets resolved) gave, for the original
 * document `source`. Without parents and empties: a node per group and per item, as ever.
 */
export function planNodes(source: DocState, state: DocState, items: readonly ExportItem[], options: NodeOptions = {}): NodePlan {
  const nodes: Json[] = [];
  const roots: number[] = [];
  const meshes: NodePlan['meshes'] = [];
  const objects: NodePlan['objects'] = new Map();
  /** Document name and extras by node index. */
  const names: string[] = [];
  const notes: TesselNode[] = [];
  const add = (name: string, node: Json, note: TesselNode = {}): number => {
    names.push(name);
    notes.push(note);
    return nodes.push({ name, ...node }) - 1;
  };
  const attach = (parent: number | null, child: number) => {
    if (parent === null) roots.push(child);
    else ((nodes[parent].children ??= []) as number[]).push(child);
  };

  // The items of one piece (a primitive each) follow each other and share an id; pieces belong to an object.
  const pieces = new Map<string, ExportItem[][]>();
  /** Skinned objects: their mesh node stands at the root of the scene (gltfSkin.ts), so they are no pieces of a hierarchy node. */
  const skinnedParts = new Map<string, ExportItem[]>();
  let last: ExportItem[] | null = null;
  for (const item of items) {
    if (options.skins?.objects.has(item.id)) {
      skinnedParts.set(item.id, [...(skinnedParts.get(item.id) ?? []), item]);
      last = null;
      continue;
    }
    if (last?.[0].id === item.id) {
      last.push(item);
      continue;
    }
    last = [item];
    const sourceId = (state.objects[item.id] as { sourceId?: string } | undefined)?.sourceId;
    const id = sourceId !== undefined && own(source.objects, sourceId) ? sourceId : item.id;
    const known = pieces.get(id);
    if (known) known.push(last);
    else pieces.set(id, [last]);
  }

  // What is written, with all parents above it.
  const empties = exportedEmpties(source, options.ids);
  const needed = new Set<string>();
  const withChildren = new Set<string>();
  const hierarchy = new Set<string>([...empties, ...(options.own ?? []), ...(options.split ?? [])].filter((id) => pieces.has(id) || own(source.objects, id)?.empty));
  // The armatures that deform an exported mesh have a node, with the bones below it.
  const armatures = [...(options.skins?.armatures ?? [])].filter((id) => own(source.objects, id)?.armature);
  for (const id of armatures) hierarchy.add(id);
  for (const id of [...pieces.keys(), ...empties, ...armatures]) {
    for (let at: string | undefined = id; at !== undefined && !needed.has(at); ) {
      needed.add(at);
      const parent = parentOf(source, at);
      if (parent) {
        hierarchy.add(at).add(parent.id);
        withChildren.add(parent.id);
      }
      at = parent?.id;
    }
  }
  const listed = new Set(source.order);
  const written = [...source.order, ...[...needed].filter((id) => !listed.has(id))].filter((id) => needed.has(id));
  /** Whether the geometry is one piece that is the object itself, not a copy of its asset somewhere else. */
  const isSingle = (id: string) => pieces.get(id)?.length === 1 && pieces.get(id)![0][0].id === id;

  // --- Groups: parent nodes without a transform, in outliner order. Objects with a parent hang there instead ---
  const groupOf = (obj: SceneObject) => (obj.groupId !== null && source.groups[obj.groupId] ? obj.groupId : null);
  const groupNode = new Map<string, number>();
  const nodeOfGroup = (id: string | null): number | null => {
    if (id === null || !source.groups[id]) return null;
    let index = groupNode.get(id);
    if (index === undefined) {
      index = add(source.groups[id].name, { children: [] }, hierarchy.size > 0 ? { kind: 'group' } : {});
      groupNode.set(id, index);
      attach(nodeOfGroup(source.groups[id].parentId), index);
    }
    return index;
  };
  const usedGroups = new Set<string>();
  const groupsAround = (first: string | null): string[] => {
    const around: string[] = [];
    for (let id = first; id !== null && source.groups[id] && !around.includes(id); id = source.groups[id].parentId) around.push(id);
    return around;
  };
  for (const id of written) if (!parentOf(source, id)) for (const group of groupsAround(groupOf(source.objects[id]))) usedGroups.add(group);
  for (const id of source.groupOrder) if (usedGroups.has(id)) nodeOfGroup(id);

  // --- Objects -----------------------------------------------------------------------------------------------
  /** The transform a hierarchy node really has in the world: what is below is relative to it. */
  const frames = new Map<string, Transform>();
  const addMesh = (name: string, parts: ExportItem[], transform: Transform, note?: TesselNode): number => {
    const node: Json = { mesh: -1 };
    writeTransform(node, transform);
    const index = add(name, node, note);
    meshes.push({ node: nodes[index], parts, name });
    return index;
  };
  /** A hidden object that an animation shows is written with a scale of 0, and the scale it has when shown is noted. */
  const hiddenAs = (id: string, transform: Transform, note?: TesselNode): [Transform, TesselNode | undefined] =>
    options.hidden?.has(id) ? [{ ...transform, scale: [0, 0, 0] }, { ...note, showScale: transform.scale }] : [transform, note];
  // Parents may come later in the outliner than their children.
  const place = (id: string): Transform | null => {
    if (!hierarchy.has(id)) return null;
    const known = frames.get(id);
    if (known) return known;
    const { transform } = source.objects[id];
    const below = withChildren.has(id) || (pieces.has(id) && !isSingle(id));
    // An armature keeps its scale: the skin is written relative to it.
    const split = !source.objects[id].armature && (options.split?.has(id) || (below && (!isUniformScale(transform.scale) || hasZeroScale(transform))));
    const frame = split ? { ...transform, scale: UNIT } : transform;
    frames.set(id, frame);
    return frame;
  };
  const attachments: [string, number][] = [];
  for (const id of written) {
    const obj = source.objects[id];
    const parts = pieces.get(id) ?? [];
    const single = isSingle(id);
    const frame = place(id);
    if (!frame) {
      const parent = nodeOfGroup(groupOf(obj));
      for (const piece of parts) {
        const index = addMesh(piece[0].name, piece, piece[0].transform);
        attach(parent, index);
        if (single) objects.set(id, { node: index, mesh: index, split: false, pieces: [] });
      }
      continue;
    }
    const parent = parentOf(source, id);
    const local = parent ? localTransform(place(parent.id)!, frame) : frame;
    const split = frame !== obj.transform;
    const note: TesselNode = {
      ...(obj.empty ? { empty: obj.empty } : {}),
      ...(obj.armature ? { armature: true as const } : {}),
      ...(split && !single ? { scale: obj.transform.scale } : {}),
      ...(parent && !inheritsScale(obj) ? { inheritScale: false } : {}),
    };
    if (parent && groupOf(obj) !== groupOf(parent)) {
      const around = groupsAround(groupOf(obj));
      note.group = around.length > 0 ? around.reverse().map((group) => source.groups[group].name) : null;
    }
    let index: number;
    let mesh: number | null = null;
    const pieceNodes: PieceNode[] = [];
    if (single && !split) {
      const [shown, shownNote] = hiddenAs(id, local, note);
      index = mesh = addMesh(obj.name, parts[0], shown, shownNote);
    } else {
      const node: Json = {};
      writeTransform(node, local);
      index = add(obj.name, node, note);
      if (single) {
        const [shown, shownNote] = hiddenAs(id, { position: [0, 0, 0], rotation: [0, 0, 0], scale: obj.transform.scale }, { kind: 'mesh', name: obj.name });
        mesh = addMesh(`${obj.name}_mesh`, parts[0], shown, shownNote);
        attach(index, mesh);
      } else {
        parts.forEach((piece, part) => {
          const [shown, shownNote] = hiddenAs(id, localTransform(frame, piece[0].transform));
          const pieceNode = addMesh(piece[0].name, piece, shown, shownNote);
          attach(index, pieceNode);
          pieceNodes.push({ node: pieceNode, itemId: piece[0].id, part });
        });
      }
    }
    objects.set(id, { node: index, mesh, split, pieces: pieceNodes });
    if (parent) attachments.push([parent.id, index]);
    else attach(nodeOfGroup(groupOf(obj)), index);
  }
  for (const [parent, child] of attachments) attach(objects.get(parent)!.node, child);

  // --- Skins: the mesh nodes of skinned objects at the root, the bones below the armatures (gltfSkin.ts) ------------
  for (const [id, parts] of skinnedParts) {
    const obj = source.objects[id];
    const hierarchyNode = objects.get(id)?.node;
    const name = hierarchyNode === undefined ? obj.name : `${obj.name}_mesh`;
    // Always at the root (a skinned mesh node must not have a parent); its group is noted for our import.
    const around = groupsAround(groupOf(obj));
    const index = add(name, { mesh: -1 }, around.length > 0 ? { group: around.reverse().map((group) => source.groups[group].name) } : {});
    meshes.push({ node: nodes[index], parts, name, skin: options.skins!.objects.get(id)!.skin });
    attach(null, index);
    if (hierarchyNode !== undefined) notes[hierarchyNode] = { ...notes[hierarchyNode], skinMesh: index };
  }
  const boneNodes: NodePlan['boneNodes'] = new Map();
  const skins = options.skins ? addRigNodes(options.skins, source, { objects, add, attach, boneNodes }) : [];

  // --- Names and notes -------------------------------------------------------------------------------------------
  const loader = new LoaderNames();
  // Objects first, then groups, then inner mesh nodes: an object keeps its name if one of the others has the same.
  const groupNodes = new Set(groupNode.values());
  const ranks = notes.map((note, i) => (groupNodes.has(i) ? 1 : note.kind === 'mesh' ? 2 : note.bone ? 0.5 : 0));
  const order = names.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b] || a - b);
  const unique = loader.nodes(order.map((i) => names[i]));
  order.forEach((i, n) => {
    const note = unique[n] === names[i] ? notes[i] : { name: names[i], ...notes[i] };
    nodes[i].name = unique[n];
    if (Object.keys(note).length > 0) nodes[i].extras = { tessel: note };
  });
  for (const mesh of meshes) mesh.name = mesh.node.name as string;
  return { nodes, roots, meshes, skins, boneNodes, objects, names: loader, hierarchy: hierarchy.size > 0 };
}
