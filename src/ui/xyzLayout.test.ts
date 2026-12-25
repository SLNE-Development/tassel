import { describe, expect, it } from 'vitest';
import { XYZ_LABEL_WIDTH, XYZ_SAMPLE, xyzStacked } from './xyzLayout';

describe('XYZ_SAMPLE', () => {
  it('is the widest value, with its sign', () => {
    expect(XYZ_SAMPLE).toBe('-12,345');
    expect(XYZ_SAMPLE.length).toBeGreaterThanOrEqual('12,345'.length + 1);
  });
});

describe('xyzStacked', () => {
  it('keeps the name on the left while every field shows its value', () => {
    // 74 for the name, three fields of 52 and three gaps of 4 between the four columns.
    const need = 52;
    const exact = XYZ_LABEL_WIDTH + 3 * need + 3 * 4;
    expect(xyzStacked(exact, need, 4)).toBe(false);
    expect(xyzStacked(exact - 1, need, 4)).toBe(true);
    expect(xyzStacked(400, need, 4)).toBe(false);
  });

  it('stacks sooner when the numbers are wider (a larger font)', () => {
    // The default panel (272 px, 248 inside): fits at normal text, not at 1.3 times.
    expect(xyzStacked(248, 52, 4)).toBe(false);
    expect(xyzStacked(248, 68, 4)).toBe(true);
  });

  it('takes the width of the name column as an argument', () => {
    expect(xyzStacked(200, 40, 4, 40)).toBe(false);
    expect(xyzStacked(200, 40, 4, 74)).toBe(true);
  });
});
