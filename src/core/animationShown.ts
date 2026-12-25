// Objects that are hidden in the document and that a visibility key shows later. DOM-free.
import { own } from './state';
import type { DocState } from './types';

/**
 * Ids (in outliner order, limited to `ids` if given) of the objects whose static flag says hidden but that a
 * visibility key shows at some frame of the animation (0 .. frameCount, the end of the animation included).
 * Exports that write the animation have to include them, although `visible` is false.
 */
export function shownLaterIds(state: Pick<DocState, 'objects' | 'order' | 'animation'>, ids?: readonly string[]): string[] {
  const animation = state.animation;
  if (!animation) return [];
  const only = ids ? new Set(ids) : null;
  return state.order.filter((id) => {
    const obj = state.objects[id];
    if (!obj || obj.visible || (only && !only.has(id))) return false;
    return own(animation.tracks, id)?.visible?.some((key) => key.value && key.frame <= animation.frameCount) ?? false;
  });
}
