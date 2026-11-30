// What query commands (anim.evaluate, instances.evaluate) report about instance sets. DOM-free.
import type { DocState, SceneObject } from '../types';

/** Most hidden / visible instance ids listed in one sample. */
const MAX_LISTED = 500;

/**
 * `{ instances: { total, visible, hidden, hiddenIds, animated } }` for an instance set (the object as evaluated
 * at a frame), `{}` for any other object. `hiddenIds` lists up to 500 ids of instances that are not shown.
 */
export function instanceVisibility(obj: SceneObject): { instances?: { total: number; visible: number; hidden: number; hiddenIds: string[]; animated: number } } {
  const set = obj.instances;
  if (!set) return {};
  const hiddenIds: string[] = [];
  let hidden = 0;
  for (const item of set.items) {
    if (item.visible !== false && obj.visible) continue;
    hidden++;
    if (hiddenIds.length < MAX_LISTED) hiddenIds.push(item.id);
  }
  return { instances: { total: set.items.length, visible: set.items.length - hidden, hidden, hiddenIds, animated: Object.keys(set.tracks ?? {}).length } };
}

/** `ids` plus the instance sets with animated instances that are not in it yet (outliner order). */
export function withAnimatedInstanceSets(state: DocState, ids: readonly string[]): string[] {
  const have = new Set(ids);
  const extra = state.order.filter((id) => !have.has(id) && Object.keys(state.objects[id]?.instances?.tracks ?? {}).length > 0);
  return extra.length > 0 ? [...ids, ...extra] : [...ids];
}
