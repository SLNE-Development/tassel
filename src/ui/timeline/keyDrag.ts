import { parseBoneRow } from './boneRows';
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

/** A dragged key marker: its row, the frames it moved between, and the document it was pressed in. */
export interface KeyMove {
  row: string;
  from: number;
  to: number;
  documentId: string;
}

/**
 * What a released key drag does: nothing if the key stayed on its frame, 'gone' if the document it was
 * pressed in (`docs`: the open ones) was closed meanwhile, else the call that moves it.
 */
export function releasedKeyDrag(moved: KeyMove | null, cameraRow: string, docs: Readonly<Record<string, unknown>>): ReturnType<typeof moveKeyCall> | 'gone' | null {
  if (!moved || moved.to === moved.from) return null;
  return Object.hasOwn(docs, moved.documentId) ? moveKeyCall(moved, cameraRow) : 'gone';
}

/**
 * What to show when the queued key move failed: the `gone` text if the document it was pressed in was closed
 * while the move waited in the command queue, else the error itself.
 */
export function failedKeyDrag(error: unknown, documentId: string, docs: Readonly<Record<string, unknown>>, gone: string): unknown {
  return Object.hasOwn(docs, documentId) ? error : new Error(gone);
}

/**
 * The `anim.move_key` call for a finished drag. The document is the one the key was pressed in, not the
 * one that is active at release, so the move cannot land in another document after a tab switch.
 */
export function moveKeyCall(moved: KeyMove, cameraRow: string): { params: Record<string, unknown>; options: { documentId: string } } {
  const bone = parseBoneRow(moved.row);
  const target = moved.row === cameraRow ? { camera: true } : bone ? { armatureId: bone.armatureId, bones: [bone.boneId] } : { ids: [moved.row] };
  return { params: { ...target, frame: moved.from, toFrame: moved.to }, options: { documentId: moved.documentId } };
}
