import { describe, expect, it } from 'vitest';
import { topBarLevel, topBarWidth, type TopBarWidths } from './topBarLayout';

// The parts of a normal German top bar, measured in CSS px.
const widths: TopBarWidths = { brand: 90, menus: 380, menuButton: 28, areas: 330, areaIcons: 96, search: 190, searchIcon: 28, spacing: 70 };

describe('top bar collapse', () => {
  it('shows everything in full while it fits', () => {
    const full = topBarWidth(widths, 0);
    expect(full).toBe(90 + 380 + 330 + 190 + 70);
    expect(topBarLevel(widths, full)).toBe(0);
    expect(topBarLevel(widths, 2000)).toBe(0);
  });

  it('collapses the search first, then the work areas, then the menus', () => {
    const at = (level: 0 | 1 | 2 | 3) => topBarWidth(widths, level);
    expect(topBarLevel(widths, at(0) - 1)).toBe(1);
    expect(topBarLevel(widths, at(1) - 1)).toBe(2);
    expect(topBarLevel(widths, at(2) - 1)).toBe(3);
  });

  it('needs less room at every level', () => {
    const needs = ([0, 1, 2, 3] as const).map((level) => topBarWidth(widths, level));
    expect(needs).toEqual([...needs].sort((a, b) => b - a));
    expect(new Set(needs).size).toBe(4);
  });

  it('stays at the last level when even that does not fit', () => {
    expect(topBarLevel(widths, 0)).toBe(3);
    expect(topBarLevel(widths, topBarWidth(widths, 3) - 1)).toBe(3);
    expect(topBarLevel(widths, topBarWidth(widths, 3))).toBe(3);
  });

  it('widens again as the room grows', () => {
    const levels = [200, 300, 400, 500, 700, 900, 1100].map((available) => topBarLevel(widths, available));
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
  });

  it('collapses sooner with a bigger font (wider parts), whatever the window', () => {
    const big: TopBarWidths = { ...widths, menus: widths.menus * 1.3, areas: widths.areas * 1.3, search: widths.search * 1.3 };
    for (const available of [600, 800, 1000]) expect(topBarLevel(big, available)).toBeGreaterThanOrEqual(topBarLevel(widths, available));
  });
});
