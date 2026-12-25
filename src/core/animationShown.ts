// Objects that are hidden in the document and that a visibility key shows later. DOM-free.
import { holdsBefore, visibleAt } from './animation';
import { own } from './state';
import type { Animation, DocState } from './types';

/**
 * Ids (in outliner order, limited to `ids` if given) of the objects whose static flag says hidden but that the
 * animation shows at some frame 0 .. frameCount (the end included). Exports that write the animation have to include
 * them, although `visible` is false. A value that holds before the first key counts, also if that key lies after the end.
 */
export function shownLaterIds(state: Pick<DocState, 'objects' | 'order' | 'animation'>, ids?: readonly string[], animation: Animation | undefined = state.animation): string[] {
  if (!animation) return [];
  const only = ids ? new Set(ids) : null;
  return state.order.filter((id) => {
    const obj = state.objects[id];
    const track = own(animation.tracks, id);
    const keys = track?.visible;
    if (!obj || obj.visible || (only && !only.has(id)) || !keys || keys.length === 0) return false;
    // The value is that of the last key at or before a frame: it only changes at keys, so frame 0 and the key frames tell.
    const hold = holdsBefore(track, 'visible');
    return [0, ...keys.map((key) => key.frame)].some((frame) => frame <= animation.frameCount && visibleAt(keys, frame, hold, false));
  });
}

/** `shownLaterIds` over several clips: the objects that any of them shows, in outliner order. */
export function shownLaterInClips(state: Pick<DocState, 'objects' | 'order'>, ids: readonly string[] | undefined, animations: readonly Animation[]): string[] {
  const shown = new Set(animations.flatMap((animation) => shownLaterIds(state, ids, animation)));
  return state.order.filter((id) => shown.has(id));
}
