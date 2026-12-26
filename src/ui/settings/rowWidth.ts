// How much room the control of a setting wants beside its label. A row whose control cannot have that much on the label's
// line puts the control on its own line (SettingRow wraps), so a choice of long names is not cut off at a large text size.

/** The characters of a segmented choice's names, at about 0.41rem a character (text size 1) plus 0.5rem of padding each. */
const REM_PER_CHARACTER = 0.41;
const REM_PER_OPTION = 0.5;

/** The width in rem at text size 1 that a segmented choice with these names needs to show them whole. */
export function segmentedWidth(titles: readonly string[]): number {
  return titles.reduce((sum, title) => sum + Math.max(title.length, 3) * REM_PER_CHARACTER + REM_PER_OPTION, 0);
}
