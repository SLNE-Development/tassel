// Which tabs of a dock tab strip show only their icon, decided from measured widths. Pure; the same idea as the
// viewport head (viewHeadLayout.ts): when the room runs out, the tabs that are not in front give up their names
// first (the tab in front keeps its name), from the last one backwards, one at a time and only as many as needed.
// If even that does not fit, the strip keeps scrolling the tab in front into view.

/** The natural widths (CSS px) of every tab in its two forms: with its name (and close button), and as an icon. */
export interface TabWidths {
  full: readonly number[];
  icon: readonly number[];
}

/**
 * For each tab whether it shows its icon only. `active` is the tab in front (never collapsed); `available` is
 * the room for all tabs together.
 */
export function collapsedTabs(widths: TabWidths, active: number, available: number): boolean[] {
  const collapsed = widths.full.map(() => false);
  let total = widths.full.reduce((sum, width) => sum + width, 0);
  for (let i = widths.full.length - 1; i >= 0 && total > available; i--) {
    if (i === active) continue;
    collapsed[i] = true;
    total -= widths.full[i] - widths.icon[i];
  }
  return collapsed;
}

/** The room for the tabs: the strip less what the slot, the gaps between the parts and the padding take. */
export function tabRoom(strip: number, slot: number, gaps: number, padding: number): number {
  return Math.max(0, strip - slot - gaps - padding);
}

export const sameFlags = (a: readonly boolean[], b: readonly boolean[]) => a.length === b.length && a.every((flag, i) => flag === b[i]);
