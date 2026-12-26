// How much of the clip bar is shown in full, decided from measured widths (pure; the same idea as the timeline
// toolbar, toolbarLayout.ts). The bar stays on one line: the blend preview goes into a popover, then everything
// but the clip tabs and "New" does. Nothing is dropped: whatever leaves the line is in the popover.

/** The natural widths (CSS px) of the parts of the bar. */
export interface ClipBarWidths {
  /** The least the clip tabs are given (they scroll beyond that). */
  tabs: number;
  /** The "new clip" button. */
  add: number;
  /** Duplicate, rename, delete. */
  edits: number;
  /** Loop and root motion. */
  modes: number;
  /** The blend preview in full: clip, seconds, start. */
  blend: number;
  /** One popover button. */
  menu: number;
  /** A divider with its room. */
  divider: number;
  /** The space between two parts. */
  gap: number;
}

/** 0: everything in the line. 1: the blend preview in a popover. 2: duplicate, rename, delete, loop, root motion and blend in one popover. */
export type ClipBarLevel = 0 | 1 | 2;

/** What the line shows at a level. */
export interface ClipBarShape {
  edits: boolean;
  modes: boolean;
  blend: boolean;
  /** The popover button, with whatever has left the line. */
  menu: boolean;
}

export function clipBarShape(level: ClipBarLevel): ClipBarShape {
  return { edits: level < 2, modes: level < 2, blend: level < 1, menu: level >= 1 };
}

/** The width the bar needs at a level. */
export function clipBarWidth(w: ClipBarWidths, level: ClipBarLevel): number {
  const shape = clipBarShape(level);
  const parts = [w.tabs, w.add, shape.edits ? w.edits : 0, shape.modes ? w.divider + w.modes : 0, shape.blend ? w.divider + w.blend : 0, shape.menu ? w.menu : 0].filter((width) => width > 0);
  return parts.reduce((sum, width) => sum + width, 0) + Math.max(0, parts.length - 1) * w.gap;
}

/** The first level at which the bar fits `available`; the last one when none does. */
export function clipBarLevel(w: ClipBarWidths, available: number): ClipBarLevel {
  for (const level of [0, 1] as const) if (clipBarWidth(w, level) <= available) return level;
  return 2;
}
