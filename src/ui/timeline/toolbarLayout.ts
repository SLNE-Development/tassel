// How much of the timeline toolbar is shown in full, decided from measured widths. Pure; the same idea as the
// viewport head (viewHeadLayout.ts): names turn into icons, then groups into menus, so the toolbar stays on one line
// and the track rows keep the height. Nothing is dropped: whatever leaves the toolbar is in a menu.

/** The natural widths (CSS px) of the parts of the toolbar in each form they can take. */
export interface ToolbarWidths {
  /** To start, previous key, play, next key, to end, loop. */
  transport: number;
  /** The frame field with the time beside it, and the frame field alone. */
  readout: { full: number; frame: number };
  /** Set key, delete key, interpolation: with the name of the first, as icons. */
  keys: { labels: number; icons: number };
  /** Show and hide from here. */
  visibility: number;
  /** Set camera key (with its name or as an icon) and the camera view. */
  camera: { labels: number; icons: number };
  /** The frame rate and length fields, and the one button that holds them. */
  range: { fields: number; menu: number };
  /** The animation tools toggle. */
  tools: number;
  /** The overflow menu button. */
  more: number;
  /** A divider with the room around it, which is also what lies between two parts. */
  divider: number;
}

/**
 * 0: everything in full. 1: names as icons. 2: frame rate and length in one popover button. 3: show/hide from
 * here, the camera and the tools in the overflow menu. 4: also set/delete key and interpolation in it. 5: the
 * time beside the frame field in it too.
 */
export type ToolbarLevel = 0 | 1 | 2 | 3 | 4 | 5;

export const LAST_LEVEL: ToolbarLevel = 5;

/** What the toolbar shows at a level. */
export interface ToolbarShape {
  names: boolean;
  keys: boolean;
  visibility: boolean;
  camera: boolean;
  tools: boolean;
  rangeFields: boolean;
  rangeMenu: boolean;
  seconds: boolean;
  more: boolean;
}

export function toolbarShape(level: ToolbarLevel): ToolbarShape {
  return {
    names: level === 0,
    keys: level < 4,
    visibility: level < 3,
    camera: level < 3,
    tools: level < 3,
    rangeFields: level < 2,
    rangeMenu: level >= 2,
    seconds: level < 5,
    more: level >= 3,
  };
}

/** The width the toolbar needs at a level. */
export function toolbarWidth(w: ToolbarWidths, level: ToolbarLevel): number {
  const shape = toolbarShape(level);
  const parts = [
    w.transport,
    shape.seconds ? w.readout.full : w.readout.frame,
    shape.keys ? (shape.names ? w.keys.labels : w.keys.icons) : 0,
    shape.visibility ? w.visibility : 0,
    shape.camera ? (shape.names ? w.camera.labels : w.camera.icons) : 0,
    shape.rangeFields ? w.range.fields : w.range.menu,
    shape.tools ? w.tools : 0,
    shape.more ? w.more : 0,
  ].filter((width) => width > 0);
  return parts.reduce((sum, width) => sum + width, 0) + Math.max(0, parts.length - 1) * w.divider;
}

/** The first level at which the toolbar fits `available`; the last one when none does. */
export function toolbarLevel(w: ToolbarWidths, available: number): ToolbarLevel {
  for (const level of [0, 1, 2, 3, 4] as const) if (toolbarWidth(w, level) <= available) return level;
  return LAST_LEVEL;
}
