// How much room the control of a setting wants beside its label. A row whose control cannot have that much on the label's
// line puts the control on its own line (SettingRow wraps), so a choice of long names is not cut off at a large text size.

/** About 0.41rem a character (text size 1) of the longest name, plus 0.5rem of padding, for every option. */
const REM_PER_CHARACTER = 0.41;
const REM_PER_OPTION = 0.5;

/** The width in rem at text size 1 that a segmented choice with these names needs to show them whole. */
export function segmentedWidth(titles: readonly string[]): number {
  // The options share the width equally, so the longest name decides how wide each one has to be.
  const longest = titles.reduce((most, title) => Math.max(most, title.length, 3), 0);
  return titles.length * (longest * REM_PER_CHARACTER + REM_PER_OPTION);
}
