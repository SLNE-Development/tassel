import { xFrame, type Scale } from './tracksCanvas';

/** Pixels the pointer must travel before a pressed key marker starts to move (as in the number fields). */
export const KEY_DRAG_THRESHOLD = 3;

/** Where a key marker was pressed: the pointer x (CSS pixels in the canvas) and the frame the key sat on. */
export interface KeyPress {
  x: number;
  from: number;
}

/**
 * The frame a pressed key marker moves to, or null while the pointer is still within the click tolerance.
 * It is the original frame plus the distance dragged, so a press beside the key's centre does not shift it.
 */
export function keyDragFrame(press: KeyPress, x: number, scale: Scale, started: boolean, max: number): number | null {
  if (!started && Math.abs(x - press.x) < KEY_DRAG_THRESHOLD) return null;
  const moved = Math.round(xFrame(scale, x) - xFrame(scale, press.x));
  return Math.min(max, Math.max(0, press.from + moved));
}
