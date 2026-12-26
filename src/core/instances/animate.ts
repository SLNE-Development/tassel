// Hooks per-instance animation into the document evaluation (core/animation.ts `animatedState`). DOM-free.
import type { DocState, SceneObject } from '../types';
import { objectIndex } from '../objectIndex';
import { animatedInstances } from './model';

/**
 * The objects of `state` at `frame` (`objects`: what the object animation produced, or null for unchanged)
 * with the instance tracks of instance sets evaluated. Returns `objects` itself when no set is animated.
 */
export function withAnimatedInstanceSets(state: DocState, objects: Record<string, SceneObject> | null, frame: number): Record<string, SceneObject> | null {
  const ids = objectIndex(state.objects).animatedSets;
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
