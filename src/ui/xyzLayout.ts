// How an XYZ row is laid out, decided from measured widths. Pure.

/** Width of the name column of an XYZ row (CSS px), as in the mock-up. */
export const XYZ_LABEL_WIDTH = 74;

/** The least a field has to show in full, however short its values are: three decimals, four digits and a sign. */
export const XYZ_FLOOR_SAMPLE = '-1,234';

/**
 * The text a row measures: the longest of the values as the fields show them (one character is as wide as
 * another in the tabular digits, so the longest string is the widest), at least the floor sample.
 */
export function xyzSample(shown: readonly string[]): string {
  return shown.reduce((longest, text) => (text.length > longest.length ? text : longest), XYZ_FLOOR_SAMPLE);
}

/**
 * `row`: the name on the left, the three fields beside it. `stacked`: the name above, the three fields
 * side by side. `column`: the name above and one field per line, when even a third of the width is too
 * little for a value. No value is ever cut off.
 */
export type XyzMode = 'row' | 'stacked' | 'column';

/** Extra room asked of a mode before the row goes back to it from a more spacious one, so that a value changing while it is scrubbed does not make the row jump. */
export const XYZ_HYSTERESIS = 6;

/**
 * The mode for a row. `inner` is the room of the row, `need` what one field needs to show its longest
 * value in full (text, the room beside it and its padding), `gap` the space between the parts. `previous`
 * is the mode it had: it is only left for a more compact one with `XYZ_HYSTERESIS` px to spare.
 */
export function xyzMode(inner: number, need: number, gap: number, previous: XyzMode = 'row', label = XYZ_LABEL_WIDTH): XyzMode {
  const rank: Record<XyzMode, number> = { row: 0, stacked: 1, column: 2 };
  const fits = (mode: XyzMode, spare: number) =>
    mode === 'row' ? label + 3 * need + 3 * gap + spare <= inner : mode === 'stacked' ? 3 * need + 2 * gap + spare <= inner : true;
  const modes: XyzMode[] = ['row', 'stacked', 'column'];
  const wanted = modes.find((mode) => fits(mode, 0)) ?? 'column';
  // Going to a more compact mode is at once; coming back to a more spacious one needs room to spare.
  if (rank[wanted] >= rank[previous]) return wanted;
  return modes.find((mode) => rank[mode] >= rank[wanted] && rank[mode] < rank[previous] && fits(mode, XYZ_HYSTERESIS)) ?? previous;
}
