// What the clip bar of the timeline shows and does, as functions of the document: the rows, the names of new clips, which
// clip the next/previous action switches to, and what the loop button writes. No React; the component is ClipBar.tsx.
import { DEFAULT_CLIP_NAME, IMPLICIT_CLIP_ID, clipLoops, clipName, orderedClips } from '../../core/clips';
import { uniqueName } from '../../core/state';
import type { DocState } from '../../core/types';

/** The longest cross-fade of the preview (the limit of `clip.preview_blend`). */
export const MAX_BLEND_SECONDS = 30;
/** The cross-fade length the bar starts with. */
export const DEFAULT_BLEND_SECONDS = 0.5;

export interface ClipRow {
  /** The id `clip.*` commands take; a document that never had clips has the one called "animation". */
  id: string;
  name: string;
  active: boolean;
  loop: boolean;
}

type ClipState = Pick<DocState, 'animation' | 'clips'>;

/** The clips in document order; a document without animation has the one default clip. `fallbackLoop`: the loop button for clips without a `loop` setting. */
export function clipRows(state: ClipState, fallbackLoop: boolean): ClipRow[] {
  const clips = orderedClips(state);
  if (clips.length === 0) return [{ id: IMPLICIT_CLIP_ID, name: DEFAULT_CLIP_NAME, active: true, loop: fallbackLoop }];
  return clips.map((clip) => ({ id: clip.clip?.id ?? IMPLICIT_CLIP_ID, name: clipName(clip), active: clip === state.animation, loop: clipLoops(clip, fallbackLoop) }));
}

/** The name of a new clip: `base` (e.g. "Clip"), numbered if a clip has it already. */
export const newClipName = (rows: readonly ClipRow[], base: string): string => uniqueName(rows.map((r) => r.name), base);

/** The clip `delta` places after the active one, round the end; null if there is no other clip. */
export function neighbourClip<R extends { active: boolean }>(rows: readonly R[], delta: number): R | null {
  if (rows.length < 2) return null;
  const at = Math.max(0, rows.findIndex((r) => r.active));
  return rows[(((at + delta) % rows.length) + rows.length) % rows.length];
}

/** The clip a blend preview from the active clip goes to by default: the one after it, else null. */
export const defaultBlendTarget = <R extends { active: boolean }>(rows: readonly R[]): R | null => neighbourClip(rows, 1);

/**
 * What the loop button does: a document whose active clip has clip data (several clips, or a named one) stores the loop
 * flag in that clip (`clip.update`); a document without clip data keeps the timeline's own flag, as before clips existed.
 */
export function loopToggle(state: ClipState, fallbackLoop: boolean): { to: boolean; store: 'clip' | 'timeline' } {
  const to = !clipLoops(state.animation, fallbackLoop);
  return { to, store: state.animation?.clip ? 'clip' : 'timeline' };
}
