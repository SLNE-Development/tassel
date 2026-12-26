import { describe, expect, it } from 'vitest';
import { headLevel, headWidth, type HeadLevel, type HeadWidths } from './viewHeadLayout';

// Roughly what the head measures at normal density in German: names are wide, icons are squares of 28 px.
const full: HeadWidths = {
  modes: { labels: 290, icons: 122, menu: 28 },
  shading: { labels: 320, icons: 122, menu: 28 },
  render: { labels: 130, icons: 62 },
  preview: 28,
  gap: 6,
};
const levels: HeadLevel[] = [0, 1, 2, 3, 4];

describe('viewport head widths', () => {
  it('shrink with every level', () => {
    const widths = levels.map((level) => headWidth(full, level));
    for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i - 1]);
  });

  it('count the gaps between the buttons of the right side and between the sides', () => {
    // Left 290; right 320 + 130 + 28 with two gaps; one gap between the sides.
    expect(headWidth(full, 0)).toBe(290 + (320 + 130 + 28 + 2 * 6) + 6);
    // Level 3: left 122; right 28 + 28 with one gap.
    expect(headWidth(full, 3)).toBe(122 + (28 + 28 + 6) + 6);
  });

  it('ignore parts that are not there', () => {
    // No render buttons (the UV work area): nothing is counted for them, no gap either.
    const noRender: HeadWidths = { ...full, render: { labels: 0, icons: 0 } };
    expect(headWidth(noRender, 0)).toBe(290 + (320 + 28 + 6) + 6);
    // No modes (a Minecraft document): only the right side.
    const noModes: HeadWidths = { ...full, modes: { labels: 0, icons: 0, menu: 0 } };
    expect(headWidth(noModes, 0)).toBe(320 + 130 + 28 + 2 * 6);
    expect(headWidth(noModes, 4)).toBe(28 + 28 + 6);
  });
});

describe('viewport head level', () => {
  it('is 0 where everything fits, also exactly', () => {
    expect(headLevel(full, 2000)).toBe(0);
    expect(headLevel(full, headWidth(full, 0))).toBe(0);
    expect(headLevel(full, headWidth(full, 0) - 1)).toBe(1);
  });

  it('picks the first level that fits, in the order shading and render, modes, menus', () => {
    expect(headLevel(full, headWidth(full, 1))).toBe(1);
    expect(headLevel(full, headWidth(full, 1) - 1)).toBe(2);
    expect(headLevel(full, headWidth(full, 2))).toBe(2);
    expect(headLevel(full, headWidth(full, 2) - 1)).toBe(3);
    expect(headLevel(full, headWidth(full, 3))).toBe(3);
    expect(headLevel(full, headWidth(full, 3) - 1)).toBe(4);
  });

  it('is the last level when nothing fits', () => {
    expect(headLevel(full, 0)).toBe(4);
    expect(headLevel(full, 50)).toBe(4);
  });

  it('keeps the head inside a 200 px 3D half at every density that is offered', () => {
    // At row height 40 an icon is 40 px wide, a group adds its padding; the least the head can take is menus only.
    const roomy: HeadWidths = {
      modes: { labels: 420, icons: 178, menu: 40 },
      shading: { labels: 470, icons: 178, menu: 40 },
      render: { labels: 190, icons: 90 },
      preview: 40,
      gap: 6,
    };
    const level = headLevel(roomy, 200 - 24);
    expect(level).toBe(4);
    expect(headWidth(roomy, level)).toBeLessThanOrEqual(200 - 24);
  });
});
