import { describe, expect, it } from 'vitest';
import { densityPresets, densityValues, effectiveRowHeight, fontStacks, SYSTEM_FONT } from './appearance';
import { defaultPreferences } from './preferences';

describe('density', () => {
  it('takes a preset over the own values, and those only when custom', () => {
    const own = { ...defaultPreferences, rowHeight: 40 };
    expect(densityValues({ ...own, density: 'compact' })).toEqual(densityPresets.compact);
    expect(densityValues({ ...own, density: 'custom' }).rowHeight).toBe(40);
  });

  it('never makes rows lower than the text needs', () => {
    expect(effectiveRowHeight(defaultPreferences)).toBe(28);
    expect(effectiveRowHeight({ ...defaultPreferences, density: 'custom', rowHeight: 22, fontScale: 1.3 })).toBeCloseTo(13 * 1.3 * 1.35 + 4);
  });
});

describe('fontStacks', () => {
  it('puts the chosen font in front of the system fonts', () => {
    expect(fontStacks({ fontFamily: 'system', fontName: 'x' }).sans).toBe(SYSTEM_FONT);
    expect(fontStacks({ fontFamily: 'plex', fontName: '' }).sans).toBe(`"IBM Plex Sans", ${SYSTEM_FONT}`);
    expect(fontStacks({ fontFamily: 'custom', fontName: '' }).sans).toBe(SYSTEM_FONT);
  });

  it('cannot be broken out of by a font name', () => {
    expect(fontStacks({ fontFamily: 'custom', fontName: 'A"; } body { \\' }).sans).toBe(`"A  body", ${SYSTEM_FONT}`);
  });
});
