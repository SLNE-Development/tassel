import { describe, expect, it } from 'vitest';
import { topBarLevel, topBarWidth, type TopBarLevel, type TopBarWidths } from './topBarLayout';

// The parts of a normal German top bar, measured in CSS px.
const widths: TopBarWidths = { brand: 90, leftGap: 8, menus: 380, menuButton: 28, areas: 330, areaIcons: 96, search: 190, searchIcon: 28, spacing: 70 };
const at = (level: TopBarLevel, w = widths) => topBarWidth(w, level);

describe('top bar collapse', () => {
  it('shows everything in full while it fits', () => {
    // The three parts side by side; centring the areas is cosmetic and costs no room.
    expect(at(0)).toBe(90 + 8 + 380 + 330 + 190 + 70);
    expect(topBarLevel(widths, at(0))).toBe(0);
    expect(topBarLevel(widths, 2000)).toBe(0);
  });

  it('collapses the search first, then the work areas, then the menus', () => {
    expect(topBarLevel(widths, at(0) - 1)).toBe(1);
    expect(topBarLevel(widths, at(1) - 1)).toBe(2);
    expect(topBarLevel(widths, at(2) - 1)).toBe(3);
  });

  it('needs less room at every level, never more', () => {
    const needs = ([0, 1, 2, 3] as const).map((level) => at(level));
    expect(needs).toEqual([...needs].sort((a, b) => b - a));
    expect(at(3)).toBeLessThan(at(2));
    expect(at(2)).toBeLessThan(at(1));
  });

  it('collapses only when the parts do not fit side by side, not for the sake of centring', () => {
    const sum = widths.brand + widths.leftGap + widths.menus + widths.areas + widths.search + widths.spacing;
    expect(topBarLevel(widths, sum)).toBe(0);
  });

  it('stays at the last level when even that does not fit', () => {
    expect(topBarLevel(widths, 0)).toBe(3);
    expect(topBarLevel(widths, at(3) - 1)).toBe(3);
    expect(topBarLevel(widths, at(3))).toBe(3);
  });

  it('widens again as the room grows', () => {
    const levels = [200, 300, 400, 500, 700, 900, 1100, 1500].map((available) => topBarLevel(widths, available));
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
  });

  it('collapses sooner with a bigger font (wider parts), whatever the window', () => {
    const big: TopBarWidths = { ...widths, menus: widths.menus * 1.3, areas: widths.areas * 1.3, search: widths.search * 1.3 };
    for (const available of [600, 800, 1000, 1300]) expect(topBarLevel(big, available)).toBeGreaterThanOrEqual(topBarLevel(widths, available));
  });
});
