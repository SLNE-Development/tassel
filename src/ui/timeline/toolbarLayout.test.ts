import { describe, expect, it } from 'vitest';
import { toolbarLevel, toolbarShape, toolbarWidth, type ToolbarLevel, type ToolbarWidths } from './toolbarLayout';

// Roughly what the toolbar measures at normal density in German.
const full: ToolbarWidths = {
  transport: 170,
  readout: { full: 176, frame: 76 },
  keys: { labels: 150, icons: 90 },
  visibility: 60,
  camera: { labels: 120, icons: 60 },
  range: { fields: 190, menu: 34 },
  tools: 30,
  more: 30,
  divider: 9,
};
const levels: ToolbarLevel[] = [0, 1, 2, 3, 4, 5];

describe('timeline toolbar widths', () => {
  it('shrink with every level', () => {
    const widths = levels.map((level) => toolbarWidth(full, level));
    for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i - 1]);
  });

  it('count a divider between the parts', () => {
    // Level 0: seven parts, six dividers.
    expect(toolbarWidth(full, 0)).toBe(170 + 176 + 150 + 60 + 120 + 190 + 30 + 6 * 9);
    // Level 5: transport, frame field, range button, overflow menu.
    expect(toolbarWidth(full, 5)).toBe(170 + 76 + 34 + 30 + 3 * 9);
  });

  it('ignore parts that are not there', () => {
    const noKeys: ToolbarWidths = { ...full, keys: { labels: 0, icons: 0 } };
    expect(toolbarWidth(noKeys, 0)).toBe(toolbarWidth(full, 0) - 150 - 9);
  });
});

describe('timeline toolbar level', () => {
  it('is 0 where everything fits, also exactly', () => {
    expect(toolbarLevel(full, 2000)).toBe(0);
    expect(toolbarLevel(full, toolbarWidth(full, 0))).toBe(0);
  });

  it('takes the first level that fits', () => {
    for (const level of levels) expect(toolbarLevel(full, toolbarWidth(full, level))).toBeLessThanOrEqual(level);
    expect(toolbarLevel(full, toolbarWidth(full, 0) - 1)).toBe(1);
    expect(toolbarLevel(full, toolbarWidth(full, 1) - 1)).toBe(2);
    expect(toolbarLevel(full, toolbarWidth(full, 2) - 1)).toBe(3);
    expect(toolbarLevel(full, toolbarWidth(full, 3) - 1)).toBe(4);
    expect(toolbarLevel(full, toolbarWidth(full, 4) - 1)).toBe(5);
  });

  it('is the last level where nothing fits', () => {
    expect(toolbarLevel(full, 0)).toBe(5);
  });

  it('picks the levels the widths of a 1440 and a 1024 px window need', () => {
    // The bottom dock is about 760 and 350 px wide there, less 12 px of padding. Level widths of the fixture:
    expect([0, 1, 2, 3, 4, 5].map((level) => toolbarWidth(full, level as ToolbarLevel))).toEqual([950, 830, 674, 536, 437, 337]);
    expect(toolbarLevel(full, 760 - 12)).toBe(2);
    expect(toolbarLevel(full, 350 - 12)).toBe(5);
    // Just under what level 5 takes nothing fits any more, and the last level stays.
    expect(toolbarLevel(full, 336)).toBe(5);
  });
});

describe('timeline toolbar shape', () => {
  it('moves every control somewhere: the toolbar or the menu, never nowhere', () => {
    for (const level of levels) {
      const shape = toolbarShape(level);
      // Hidden from the bar means in the menu.
      if (!shape.keys || !shape.visibility || !shape.camera || !shape.tools || !shape.seconds) expect(shape.more).toBe(true);
      expect(shape.rangeFields || shape.rangeMenu).toBe(true);
      expect(shape.rangeFields).not.toBe(shape.rangeMenu);
    }
  });
});
