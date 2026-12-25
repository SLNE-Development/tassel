// Rotating and scaling several objects as one unit about a common pivot (object mode, multi-selection).
// The maths is in src/core/transformMath.ts (shared with scene.transform_objects); this adapts it to three.js types.
import type { Quaternion, Vector3 } from 'three';
import * as core from '../core/transformMath';
import { followingPlaces, same3 } from '../core/hierarchy';
import { sameChannels } from '../core/parentKeys';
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
 * from what was `shown`. The commands take what is left out from where the parent takes a child, so an unchanged
 * channel is given too where that is another value (a mirrored unit). `state` is the document as displayed.
 */
export function dragItems(state: DocState, shown: ReadonlyMap<string, Transform>, dragged: ReadonlyMap<string, Transform>): DragItem[] {
  const items: DragItem[] = [];
  const following = followingPlaces(state, dragged);
  for (const [id, next] of dragged) {
    const t = Object.hasOwn(state.objects, id) ? shown.get(id) : undefined;
    if (!t) continue;
    const item: DragItem = { id };
    const followed = following.get(id);
    for (const channel of ['position', 'rotation', 'scale'] as const) {
      if (!same3(next[channel], t[channel]) || (followed && !sameChannels(followed, next, [channel]))) item[channel] = next[channel];
    }
    if (item.position || item.rotation || item.scale) items.push(item);
  }
  return items;
}
