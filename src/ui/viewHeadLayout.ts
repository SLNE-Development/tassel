// How much of the viewport head is shown in full, decided from measured widths. Pure.
//
// The head has a mode switch on the left (Object, Vertices, Edges, Faces and whatever other modes are
// added), and on the right the shading (Solid, Wireframe, Material, Studio), the render buttons (path
// tracer, studio settings) and the preview options. Its room is the width of the 3D view, which can be
// small (the UV work area at 1024 px leaves the 3D half about 200 px).

/** The natural widths (CSS px) of a part in each form it can take; 0 for a part that is not there. */
export interface HeadWidths {
  /** The mode switch with names, as icons, as one menu button. */
  modes: { labels: number; icons: number; menu: number };
  /** The shading buttons with names, as icons, and the one button that holds them and the render buttons. */
  shading: { labels: number; icons: number; menu: number };
  /** The path tracer and studio settings buttons: the path tracer with its name, both as icons. */
  render: { labels: number; icons: number };
  /** The preview options button. */
  preview: number;
  /** The space between the buttons of the right side, and the least that stays free between the two sides. */
  gap: number;
}

/**
 * 0: everything in full. 1: shading and render buttons as icons. 2: also the modes as icons. 3: the shading
 * and render buttons in one menu button. 4: also the modes in one menu button.
 */
export type HeadLevel = 0 | 1 | 2 | 3 | 4;

/** The width the head needs at a level. */
export function headWidth(w: HeadWidths, level: HeadLevel): number {
  const left = level >= 4 ? w.modes.menu : level >= 2 ? w.modes.icons : w.modes.labels;
  const right = [
    level >= 3 ? w.shading.menu : level >= 1 ? w.shading.icons : w.shading.labels,
    level >= 3 ? 0 : level >= 1 ? w.render.icons : w.render.labels,
    w.preview,
  ].filter((width) => width > 0);
  const rightWidth = right.reduce((sum, width) => sum + width, 0) + Math.max(0, right.length - 1) * w.gap;
  // Between the sides: at least one gap, when both are there.
  return left + rightWidth + (left > 0 && rightWidth > 0 ? w.gap : 0);
}

/** The first level at which the head fits `available`; the last one when none does. */
export function headLevel(w: HeadWidths, available: number): HeadLevel {
  for (const level of [0, 1, 2, 3] as const) if (headWidth(w, level) <= available) return level;
  return 4;
}
