// How much of the top bar is shown in full, decided from measured widths. Pure.

/** The natural widths (CSS px) of the parts of the top bar, in the form they take at each level. */
export interface TopBarWidths {
  /** Mark and name. */
  brand: number;
  /** The gap between the mark and the menus. */
  leftGap: number;
  /** All menus side by side. */
  menus: number;
  /** The single button that holds them all. */
  menuButton: number;
  /** The work areas with their names. */
  areas: number;
  /** The work areas as icons. */
  areaIcons: number;
  /** The command search button with text and key. */
  search: number;
  /** The command search button as an icon. */
  searchIcon: number;
  /** Padding, the gaps between the three cells, and a little room that stays empty to grab the window by. */
  spacing: number;
}

/**
 * 0: everything in full. 1: the search is an icon. 2: also the work areas are icons. 3: also the menus
 * sit in one menu button. The window buttons are not part of this: they never give way.
 */
export type TopBarLevel = 0 | 1 | 2 | 3;

/**
 * The width the bar needs at a level: the three parts side by side. Centring the work areas is cosmetic:
 * the grid centres them when both sides leave room, otherwise they drift towards the wider side. It is
 * not a reason to collapse anything.
 */
export function topBarWidth(w: TopBarWidths, level: TopBarLevel): number {
  const left = w.brand + w.leftGap + (level >= 3 ? w.menuButton : w.menus);
  const right = level >= 1 ? w.searchIcon : w.search;
  const centre = level >= 2 ? w.areaIcons : w.areas;
  return left + centre + right + w.spacing;
}

/** The first level, in the order search, work areas, menus, at which the bar fits `available`; the last one when none does. */
export function topBarLevel(w: TopBarWidths, available: number): TopBarLevel {
  for (const level of [0, 1, 2] as const) if (topBarWidth(w, level) <= available) return level;
  return 3;
}
