import { describe, expect, it } from 'vitest';
import { clipBarLevel, clipBarShape, clipBarWidth, type ClipBarLevel, type ClipBarWidths } from './clipBarLayout';

// Roughly what the bar measures at normal density in German.
const widths: ClipBarWidths = { tabs: 96, add: 28, edits: 92, modes: 60, blend: 330, menu: 36, divider: 9, gap: 4 };
const levels: ClipBarLevel[] = [0, 1, 2];

describe('clip bar widths', () => {
  it('shrink with every level', () => {
    const w = levels.map((level) => clipBarWidth(widths, level));
    expect(w[1]).toBeLessThan(w[0]);
    expect(w[2]).toBeLessThan(w[1]);
  });

  it('count the dividers and the gaps between the parts', () => {
    // tabs, add, edits, modes (+ divider), blend (+ divider): five parts, four gaps.
    expect(clipBarWidth(widths, 0)).toBe(96 + 28 + 92 + (9 + 60) + (9 + 330) + 4 * 4);
    // tabs, add, edits, modes, menu.
    expect(clipBarWidth(widths, 1)).toBe(96 + 28 + 92 + (9 + 60) + 36 + 4 * 4);
    // tabs, add, menu.
    expect(clipBarWidth(widths, 2)).toBe(96 + 28 + 36 + 2 * 4);
  });

  it('pick the first level that fits, the last when none does', () => {
    expect(clipBarLevel(widths, 2000)).toBe(0);
    expect(clipBarLevel(widths, clipBarWidth(widths, 0))).toBe(0);
    expect(clipBarLevel(widths, clipBarWidth(widths, 0) - 1)).toBe(1);
    expect(clipBarLevel(widths, clipBarWidth(widths, 1) - 1)).toBe(2);
    expect(clipBarLevel(widths, 10)).toBe(2);
  });

  it('keeps everything reachable: what is not in the line is in the popover', () => {
    for (const level of levels) {
      const shape = clipBarShape(level);
      const inLine = [shape.edits, shape.modes, shape.blend];
      if (inLine.includes(false)) expect(shape.menu).toBe(true);
    }
  });
});
