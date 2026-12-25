import { describe, expect, it } from 'vitest';
import { topBarLevel, topBarWidth, type TopBarLevel, type TopBarWidths } from './topBarLayout';

// The parts of a normal German top bar, measured in CSS px.
const widths: TopBarWidths = { brand: 90, leftGap: 8, menus: 380, menuButton: 28, areas: 330, areaIcons: 96, search: 190, searchIcon: 28, spacing: 70 };
const at = (level: TopBarLevel, w = widths) => topBarWidth(w, level);

describe('top bar collapse', () => {
  it('shows everything in full while it fits', () => {
    // The work areas are centred: both sides take the room of the wider one (the menus side).
    expect(at(0)).toBe(330 + 2 * (90 + 8 + 380) + 70);
    expect(topBarLevel(widths, at(0))).toBe(0);
    expect(topBarLevel(widths, 2000)).toBe(0);
  });

  it('collapses the search first, then the work areas, then the menus', () => {
    // The search side is the wider one here, so turning it into an icon is what gives room first.
    const balanced: TopBarWidths = { ...widths, menus: 60 };
    expect(topBarLevel(balanced, at(0, balanced) - 1)).toBe(1);
    expect(topBarLevel(balanced, at(1, balanced) - 1)).toBe(2);
    expect(topBarLevel(balanced, at(2, balanced) - 1)).toBe(3);
  });

  it('skips a step that would give no room: with the menus wider than the search, a search icon changes nothing', () => {
    expect(at(1)).toBe(at(0));
    expect(topBarLevel(widths, at(0) - 1)).toBe(2);
    expect(topBarLevel(widths, at(2) - 1)).toBe(3);
  });

  it('needs less room at every level, never more', () => {
    const needs = ([0, 1, 2, 3] as const).map((level) => at(level));
    expect(needs).toEqual([...needs].sort((a, b) => b - a));
    expect(at(3)).toBeLessThan(at(2));
    expect(at(2)).toBeLessThan(at(1));
  });

  it('does not let the work areas leave the centre: the narrower side counts as wide as the wider', () => {
    // A bar the sum of the parts fits (left + areas + right) but the centred areas would be pushed aside.
    const sum = widths.brand + widths.leftGap + widths.menus + widths.areas + widths.search + widths.spacing;
    expect(sum).toBeLessThan(at(0));
    expect(topBarLevel(widths, sum)).toBeGreaterThan(0);
  });

  it('lets the search side set the width when it is the wider one', () => {
    const wide: TopBarWidths = { ...widths, menus: 40, search: 400 };
    expect(at(0, wide)).toBe(330 + 2 * 400 + 70);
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
