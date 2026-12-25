// What a gizmo drag changed: the transform items committed when the mouse button is released.
import { MathUtils } from 'three/webgpu';
import type { Transform, Vec3 } from '../core/types';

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

/** The change of one object of a group drag (rotate / scale about a shared pivot), or null. */
export function groupChange(id: string, next: Transform, shown: Transform): TransformItem | null {
  const item: TransformItem = { id };
  const position = roundVec3(next.position);
  const rotation = roundVec3(next.rotation);
  const scale = roundVec3(next.scale);
  if (!sameVec3(position, roundVec3(shown.position))) item.position = position;
  if (!sameVec3(rotation, roundVec3(shown.rotation))) item.rotation = rotation;
  if (!sameVec3(scale, roundVec3(shown.scale))) item.scale = scale;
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

/** The items of a group drag: `next` are the new transforms, `start` the ones the drag began with. */
export function groupDragItems(
  objects: Readonly<Record<string, unknown>> | undefined,
  next: ReadonlyMap<string, Transform>,
  start: ReadonlyMap<string, Transform>,
): { items: TransformItem[]; gone: boolean } {
  const items: TransformItem[] = [];
  let gone = false;
  for (const [id, transform] of next) {
    if (!objects?.[id]) {
      gone = true;
      continue;
    }
    const item = groupChange(id, transform, start.get(id)!);
    if (item) items.push(item);
  }
  return { items, gone };
}

/**
 * The command that commits dragged items: always for the document the drag began in (`options.documentId`),
 * whichever tab is active when the button is released. Animated objects get a pose at the playhead.
 */
export function dragCommand(
  docId: string | null,
  tracks: Readonly<Record<string, unknown>> | undefined,
  items: TransformItem[],
  frameOf: (docId: string) => number,
):
  | { command: 'anim.set_pose'; params: { frame: number; items: TransformItem[]; autoKey: true }; options?: { documentId: string } }
  | { command: 'scene.set_transform'; params: { items: TransformItem[] }; options?: { documentId: string } } {
  const options = docId === null ? undefined : { documentId: docId };
  const animated = tracks !== undefined && docId !== null && items.some((item) => Object.hasOwn(tracks, item.id));
  return animated
    ? { command: 'anim.set_pose', params: { frame: frameOf(docId!), items, autoKey: true }, options }
    : { command: 'scene.set_transform', params: { items }, options };
}
