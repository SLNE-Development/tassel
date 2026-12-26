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
 * Moving snaps to `base.minecraftSnapMove` model pixels (default 1), rotating to `base.minecraftSnapRotate` degrees
 * (default 22.5). The fine-snapping keys (Shift, Ctrl by default) make the steps a quarter and a tenth as big
 * (a quarter pixel and 5.625 degrees, a tenth of a pixel and 2.25 degrees by default); the tenth wins over the quarter.
 */
export function snapSteps(shift: boolean, ctrl: boolean, base: MinecraftSnapSettings = minecraftSnapDefaults): SnapSteps {
  const factor = ctrl ? 0.1 : shift ? 0.25 : 1;
  return { translation: PIXEL * base.minecraftSnapMove * factor, rotation: base.minecraftSnapRotate * factor };
}

/** The steps of snapping in Minecraft documents (preferences): model pixels and degrees. */
export interface MinecraftSnapSettings {
  minecraftSnapMove: number;
  minecraftSnapRotate: number;
}

const minecraftSnapDefaults: MinecraftSnapSettings = { minecraftSnapMove: 1, minecraftSnapRotate: 22.5 };

/** The settings of snapping in free documents (preferences). */
export interface FreeSnapSettings {
  freeSnap: boolean;
  freeSnapMove: number;
  freeSnapRotate: number;
  freeSnapScale: number;
}

/** What `gizmoSnap` reads from the preferences; the Minecraft steps are the ones of the factory settings when not given. */
export type SnapSettings = FreeSnapSettings & Partial<MinecraftSnapSettings>;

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
export function gizmoSnap(minecraft: boolean, settings: SnapSettings, keys: { shift: boolean; ctrl: boolean }): GizmoSnap | null {
  if (minecraft) return { ...snapSteps(keys.shift, keys.ctrl, { minecraftSnapMove: settings.minecraftSnapMove ?? minecraftSnapDefaults.minecraftSnapMove, minecraftSnapRotate: settings.minecraftSnapRotate ?? minecraftSnapDefaults.minecraftSnapRotate }), scale: null };
  return freeSnapSteps(settings, keys.ctrl);
}

export const sameSnap = (a: GizmoSnap | null, b: GizmoSnap | null): boolean =>
  a === b || (a !== null && b !== null && a.translation === b.translation && a.rotation === b.rotation && a.scale === b.scale);
