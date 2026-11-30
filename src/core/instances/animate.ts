// Hooks per-instance animation into the document evaluation (core/animation.ts `animatedState`). DOM-free.
import type { DocState, SceneObject } from '../types';
import { animatedInstances } from './model';

// Ids of the instance sets with instance tracks per objects record (immutable), so they are not searched every frame.
const animatedSets = new WeakMap<object, string[]>();

function setsWithTracks(objects: DocState['objects']): string[] {
  let ids = animatedSets.get(objects);
  if (!ids) {
    ids = Object.keys(objects).filter((id) => {
      const tracks = objects[id].instances?.tracks;
      return tracks !== undefined && Object.keys(tracks).length > 0;
    });
    animatedSets.set(objects, ids);
  }
  return ids;
}

/**
 * The objects of `state` at `frame` (`objects`: what the object animation produced, or null for unchanged)
 * with the instance tracks of instance sets evaluated. Returns `objects` itself when no set is animated.
 */
export function withAnimatedInstanceSets(state: DocState, objects: Record<string, SceneObject> | null, frame: number): Record<string, SceneObject> | null {
  const ids = setsWithTracks(state.objects);
  if (ids.length === 0) return objects;
  let out = objects;
  for (const id of ids) {
    const obj = (out ?? state.objects)[id];
    const set = obj.instances!;
    const animated = animatedInstances(set, frame);
    if (animated === set) continue;
    out ??= { ...state.objects };
    out[id] = { ...obj, instances: animated };
  }
  return out;
}
