// The frames the timeline shows (`start` to `end`) and how zooming changes them. Pure, so the wheel and the
// keyboard actions share it.

export interface FrameWindow {
  start: number;
  end: number;
}

/** The narrowest window (in frames). */
export const MIN_SPAN = 4;

/** The widest window for an animation of `frameCount` frames: a bit more than the animation itself. */
export const maxSpan = (frameCount: number): number => Math.max(frameCount - 1, 1) * 1.5 + 10;

/**
 * The window after zooming by `factor` (above 1 shows more frames, below 1 fewer) about the frame `at`: that frame
 * keeps its place on the screen. The width stays between `MIN_SPAN` and `limit`.
 */
export function zoomWindow(view: FrameWindow, factor: number, at: number, limit: number): FrameWindow {
  const span = view.end - view.start;
  const next = Math.min(limit, Math.max(MIN_SPAN, span * factor));
  const start = at - ((at - view.start) / span) * next;
  return { start, end: start + next };
}

/** One step of the keyboard zoom: a quarter fewer frames when zooming in. */
export const KEY_STEP = 1.25;
