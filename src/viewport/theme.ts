import type { ResolvedTheme } from '../core/themes';

/** Colours of the 3D viewport for one theme. Selection and edit highlights use the accent colour of the appearance. */
export interface ViewportPalette {
  background: string;
  gridMinor: string;
  gridMajor: string;
  axisX: string;
  axisZ: string;
  clay: string;
  wire: string;
  /** Other objects while one is being edited. */
  clayDim: string;
  wireDim: string;
  /** Edges and unselected vertices of the edited object on its clay surface. */
  editEdge: string;
  editVertex: string;
  editVertexRim: string;
  /** Marked edges of the edited object (the same colours as `--seam` and `--sharp` in index.css). */
  editSeam: string;
  editSharp: string;
  /** Captions of screenshot sheets, on `background`. */
  caption: string;
}

export function paletteOf(theme: ResolvedTheme): ViewportPalette {
  const { colors, clayDim, wireDim, editEdge, editVertex, editVertexRim, editSeam, editSharp, caption } = theme;
  return {
    background: colors.viewport,
    gridMinor: colors.gridMinor,
    gridMajor: colors.gridMajor,
    axisX: theme.axisLineX,
    axisZ: theme.axisLineZ,
    clay: colors.clay,
    wire: colors.wire,
    clayDim,
    wireDim,
    editEdge,
    editVertex,
    editVertexRim,
    editSeam,
    editSharp,
    caption,
  };
}
