// What a gizmo drag changed: the transform items committed when the mouse button is released.
import { MathUtils } from 'three/webgpu';
import { sameChannels } from '../core/parentKeys';
import type { DocState, PolyMesh, Transform, Vec3 } from '../core/types';

export type TransformItem = { id: string; position?: Vec3; rotation?: Vec3; scale?: Vec3 };
export type GizmoMode = 'translate' | 'rotate' | 'scale';

/** The part of a three.js group that a drag changes. */
export interface DraggedGroup {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
export const toVec3 = (v: { x: number; y: number; z: number }): Vec3 => [round(v.x), round(v.y), round(v.z)];
const roundVec3 = (v: Vec3): Vec3 => [round(v[0]), round(v[1]), round(v[2])];
const sameVec3 = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** A transform value read from a group, rounded like the one it is compared with. */
export const rotationOf = (g: DraggedGroup): Vec3 =>
  toVec3({ x: MathUtils.radToDeg(g.rotation.x), y: MathUtils.radToDeg(g.rotation.y), z: MathUtils.radToDeg(g.rotation.z) });

/**
 * The change of one object of an object-mode drag, or null if there is none. `shown` is the pose that was
 * displayed when the drag began. Only the channel of the gizmo mode is compared, and both sides are rounded
 * alike, so that a click without movement, or a rotation, does not turn into a position change.
 */
export function objectChange(id: string, group: DraggedGroup, shown: Transform, mode: GizmoMode): TransformItem | null {
  const item: TransformItem = { id };
  if (mode === 'translate') {
    const position = toVec3(group.position);
    if (!sameVec3(position, roundVec3(shown.position))) item.position = position;
  } else if (mode === 'rotate') {
    const rotation = rotationOf(group);
    if (!sameVec3(rotation, roundVec3(shown.rotation))) item.rotation = rotation;
  } else {
    const scale = toVec3(group.scale);
    if (!sameVec3(scale, roundVec3(shown.scale))) item.scale = scale;
  }
  return item.position || item.rotation || item.scale ? item : null;
}

/**
 * The change of one object of a group drag (rotate / scale about a shared pivot), or null. The commands take a
 * channel that is left out from where the dragged parents take the object (`followed`), so an unchanged one is given
 * too where that is another value (a mirrored unit).
 */
export function groupChange(id: string, next: Transform, shown: Transform, followed?: Transform): TransformItem | null {
  const item: TransformItem = { id };
  const position = roundVec3(next.position);
  const rotation = roundVec3(next.rotation);
  const scale = roundVec3(next.scale);
  const strays = (channel: 'position' | 'rotation' | 'scale') => followed !== undefined && !sameChannels(followed, next, [channel]);
  if (!sameVec3(position, roundVec3(shown.position)) || strays('position')) item.position = position;
  if (!sameVec3(rotation, roundVec3(shown.rotation)) || strays('rotation')) item.rotation = rotation;
  if (!sameVec3(scale, roundVec3(shown.scale)) || strays('scale')) item.scale = scale;
  return item.position || item.rotation || item.scale ? item : null;
}

/** An object of a drag as the commit needs it: its group now and the pose that was displayed when the drag began. */
export interface DraggedObject {
  id: string;
  group: DraggedGroup;
  shown: Transform;
}

/**
 * The items of an object-mode drag. `objects` are the objects of the document the drag began in, not of the
 * document that is active now: an object that is gone from there is left out.
 */
export function objectDragItems(
  objects: Readonly<Record<string, unknown>> | undefined,
  dragged: readonly DraggedObject[],
  mode: GizmoMode,
): TransformItem[] {
  const items: TransformItem[] = [];
  for (const { id, group, shown } of dragged) {
    if (!objects?.[id]) continue;
    const item = objectChange(id, group, shown, mode);
    if (item) items.push(item);
  }
  return items;
}

/**
 * The items of a group drag: `next` are the new transforms, `start` the ones the drag began with. `following` says
 * where objects below other dragged ones would be if they only followed those (`followingPlaces`).
 */
export function groupDragItems(
  objects: Readonly<Record<string, unknown>> | undefined,
  next: ReadonlyMap<string, Transform>,
  start: ReadonlyMap<string, Transform>,
  following?: ReadonlyMap<string, Transform>,
): { items: TransformItem[]; gone: boolean } {
  const items: TransformItem[] = [];
  let gone = false;
  for (const [id, transform] of next) {
    if (!objects?.[id]) {
      gone = true;
      continue;
    }
    const item = groupChange(id, transform, start.get(id)!, following?.get(id));
    if (item) items.push(item);
  }
  return { items, gone };
}

/**
 * The command that commits dragged items: always for the document the drag began in (`options.documentId`),
 * whichever tab is active when the button is released. Objects that are animated, by keys of their own or by their
 * parents, get a pose at the playhead.
 */
export function dragCommand(
  docId: string | null,
  isAnimated: (id: string) => boolean,
  items: TransformItem[],
  frameOf: (docId: string) => number,
):
  | { command: 'anim.set_pose'; params: { frame: number; items: TransformItem[]; autoKey: true }; options?: { documentId: string } }
  | { command: 'scene.set_transform'; params: { items: TransformItem[] }; options?: { documentId: string } } {
  const options = docId === null ? undefined : { documentId: docId };
  const animated = docId !== null && items.some((item) => isAnimated(item.id));
  return animated
    ? { command: 'anim.set_pose', params: { frame: frameOf(docId!), items, autoKey: true }, options }
    : { command: 'scene.set_transform', params: { items }, options };
}

/** What an edit-mode gizmo drag started on. The selection, the tab and the mesh can change before it ends. */
export interface EditDragStart {
  docId: string | null;
  objectId: string;
  /** The vertices that were selected. */
  vertices: readonly number[];
  mode: GizmoMode;
  /** The gizmo position, in the object's local space. */
  pivot: Vec3;
  mesh: PolyMesh;
}

/** Why an edit-mode drag cannot be committed any more. */
export type EditDragLost = 'gone' | 'left-edit' | 'mesh-changed';

export interface MeshTransformParams {
  objectId: string;
  vertices: number[];
  pivot: Vec3;
  translate?: Vec3;
  rotate?: Vec3;
  scale?: Vec3;
}

/** Whether vertex indices of `a` still mean the same vertices in `b`. Moved vertices do not matter. */
function sameTopology(a: PolyMesh, b: PolyMesh): boolean {
  if (a === b) return true;
  if (a.positions.length !== b.positions.length) return false;
  return a.faces === b.faces || (a.faces.length === b.faces.length && a.faces.every((face, f) => face.length === b.faces[f].length && face.every((v, i) => v === b.faces[f][i])));
}

/**
 * The `mesh.transform` of an edit-mode drag: the vertices it started with, on the object it started on, in the
 * document it started in. `state` is that document now, `gizmo` the pivot object at the release. Null if the
 * gizmo did not move; `lost` if the drag cannot be applied any more.
 */
export function editDragCommand(
  start: EditDragStart,
  state: DocState | undefined,
  gizmo: DraggedGroup,
): { lost: EditDragLost } | { params: MeshTransformParams; options?: { documentId: string } } | null {
  const [x, y, z] = start.pivot;
  const params: MeshTransformParams = { objectId: start.objectId, vertices: [...start.vertices], pivot: roundVec3(start.pivot) };
  if (start.mode === 'translate') {
    const translate = toVec3({ x: gizmo.position.x - x, y: gizmo.position.y - y, z: gizmo.position.z - z });
    if (!sameVec3(translate, [0, 0, 0])) params.translate = translate;
  } else if (start.mode === 'rotate') {
    const rotate = rotationOf(gizmo);
    if (!sameVec3(rotate, [0, 0, 0])) params.rotate = rotate;
  } else {
    const scale = toVec3(gizmo.scale);
    if (!sameVec3(scale, [1, 1, 1])) params.scale = scale;
  }
  if (!params.translate && !params.rotate && !params.scale) return null;
  const obj = state?.objects[start.objectId];
  if (!state || !obj) return { lost: 'gone' };
  if (state.edit?.objectId !== start.objectId) return { lost: 'left-edit' };
  if (!sameTopology(start.mesh, obj.mesh)) return { lost: 'mesh-changed' };
  return { params, ...(start.docId === null ? {} : { options: { documentId: start.docId } }) };
}
