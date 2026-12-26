import { timelineRowModes, type TimelineRowMode } from '../../core/preferences';
import { trackChannels } from '../../core/playhead';
import { own } from '../../core/state';
import type { DocState } from '../../core/types';

export { timelineRowModes, type TimelineRowMode };

type RowSource = Pick<DocState, 'animation' | 'selection' | 'objects' | 'order'>;

/**
 * The objects with a row in the timeline, top to bottom (the camera always has one besides). `selection`:
 * the selected objects, in selection order. `all`: every object with keys, plus the selected ones, in
 * outliner order.
 */
export function timelineRowIds(state: RowSource, mode: TimelineRowMode): string[] {
  if (mode === 'selection') return state.selection.filter((id) => own(state.objects, id) !== undefined);
  const selected = new Set(state.selection);
  const tracks = state.animation?.tracks;
  return state.order.filter((id) => own(state.objects, id) !== undefined && (selected.has(id) || (tracks !== undefined && trackChannels(own(tracks, id)).length > 0)));
}
