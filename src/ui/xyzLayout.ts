// Whether an XYZ row has room for the name on its left, decided from measured widths. Pure.

/** Width of the name column of an XYZ row (CSS px), as in the mock-up. */
export const XYZ_LABEL_WIDTH = 74;

/** The widest value a field has to show in full: three decimals, five digits and a sign. */
export const XYZ_SAMPLE = '-12,345';

/**
 * Whether the row has to stack (name above the three fields) instead of putting the name on its left.
 * `inner` is the room of the row, `need` what one field needs to show its longest value in full (text
 * and the field's own edge and padding), `gap` the space between the parts. The row layout is kept as long
 * as every field can show its value; below that the fields take the whole width, which is a third each.
 */
export function xyzStacked(inner: number, need: number, gap: number, label = XYZ_LABEL_WIDTH): boolean {
  return label + 3 * need + 3 * gap > inner;
}
