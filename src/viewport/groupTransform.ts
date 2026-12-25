// Rotating and scaling several objects as one unit about a common pivot (object mode, multi-selection).
// The maths is in src/core/transformMath.ts (shared with scene.transform_objects); this adapts it to three.js types.
import type { Quaternion, Vector3 } from 'three';
import * as core from '../core/transformMath';
import { ancestorsOf, same3 } from '../core/hierarchy';
import type { DocState, Transform, Vec3 } from '../core/types';

const toVec3 = (v: Vector3): Vec3 => [v.x, v.y, v.z];

/** The transform after rotating the object by `rotation` (world space) about `pivot`. */
export function rotateAbout(t: Transform, pivot: Vector3, rotation: Quaternion): Transform {
  return core.rotateAbout(t, toVec3(pivot), core.quaternionMatrix(rotation.x, rotation.y, rotation.z, rotation.w));
}

/**
 * The transform after scaling the object by `scale` along the world axes about `pivot`.
 * Exact for a uniform `scale` and for axis-aligned objects, otherwise the closest per-axis scale
 * (see `scaleAbout` in core/transformMath.ts).
 */
export function scaleAbout(t: Transform, pivot: Vector3, scale: Vector3): Transform {
  return core.scaleAbout(t, toVec3(pivot), toVec3(scale));
}

export interface DragItem {
  id: string;
  position?: Vec3;
  rotation?: Vec3;
  scale?: Vec3;
}

/**
 * What a drag of several objects changed, as items of scene.set_transform / anim.set_pose: the channels that differ
 * from what was `shown`. A child of another dragged object is given whole: the commands take what is left out from
 * where the parent took the child, and that differs from the dragged value when the unit was mirrored.
 */
export function dragItems(state: DocState, shown: ReadonlyMap<string, Transform>, dragged: ReadonlyMap<string, Transform>): DragItem[] {
  const items: DragItem[] = [];
  let changed = false;
  for (const [id, next] of dragged) {
    const t = Object.hasOwn(state.objects, id) ? shown.get(id) : undefined;
    if (!t) continue;
    const item: DragItem = { id };
    if (!same3(next.position, t.position)) item.position = next.position;
    if (!same3(next.rotation, t.rotation)) item.rotation = next.rotation;
    if (!same3(next.scale, t.scale)) item.scale = next.scale;
    const differs = Boolean(item.position || item.rotation || item.scale);
    changed ||= differs;
    if (ancestorsOf(state, id).some((ancestor) => dragged.has(ancestor.id))) items.push({ id, ...next });
    else if (differs) items.push(item);
  }
  return changed ? items : [];
}
