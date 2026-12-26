/** Gizmo snapping. Minecraft documents snap to the pixel grid; free documents snap when the settings say so. */

export interface SnapSteps {
  /** Meters. */
  translation: number;
  /** Degrees. */
  rotation: number;
}

/** What the gizmo is set to: the steps of moving, rotating and scaling (null: that mode does not snap). */
export interface GizmoSnap extends SnapSteps {
  scale: number | null;
}

/** One model pixel in meters. */
const PIXEL = 1 / 16;

/**
 * Moving snaps to whole model pixels, rotating to 22.5 degrees. Shift makes the steps a quarter as big
 * (a quarter pixel, 5.625 degrees), Ctrl a tenth (a tenth of a pixel, 2.25 degrees); Ctrl wins over Shift.
 */
export function snapSteps(shift: boolean, ctrl: boolean): SnapSteps {
  const factor = ctrl ? 0.1 : shift ? 0.25 : 1;
  return { translation: PIXEL * factor, rotation: 22.5 * factor };
}

/** The settings of snapping in free documents (preferences). */
export interface FreeSnapSettings {
  freeSnap: boolean;
  freeSnapMove: number;
  freeSnapRotate: number;
  freeSnapScale: number;
}

/**
 * The steps of a free document: none while snapping is off, the three set steps while it is on. Holding the key
 * (`invert`, Ctrl) does the opposite for as long as it is held: it snaps when snapping is off and frees the
 * gizmo when it is on.
 */
export function freeSnapSteps(settings: FreeSnapSettings, invert: boolean): GizmoSnap | null {
  if (settings.freeSnap === invert) return null;
  return { translation: settings.freeSnapMove, rotation: settings.freeSnapRotate, scale: settings.freeSnapScale };
}

/** What the gizmo snaps to in a document: the pixel grid of a Minecraft one, the settings' steps in a free one. */
export function gizmoSnap(minecraft: boolean, settings: FreeSnapSettings, keys: { shift: boolean; ctrl: boolean }): GizmoSnap | null {
  if (minecraft) return { ...snapSteps(keys.shift, keys.ctrl), scale: null };
  return freeSnapSteps(settings, keys.ctrl);
}

export const sameSnap = (a: GizmoSnap | null, b: GizmoSnap | null): boolean =>
  a === b || (a !== null && b !== null && a.translation === b.translation && a.rotation === b.rotation && a.scale === b.scale);
