import { describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const standard = { numberDecimals: 3, lengthUnit: 'm', scrubSpeed: 1 } as const;

describe('the number format of a field', () => {
  it('is the look the fields always had with the default settings', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    const f = numberFormatOf(standard, 'de', { length: true, free: true });
    expect(f.format(1.5)).toBe('1,5');
    expect(f.format(0.0001)).toBe('0,0001');
    expect(f.format(1.23456)).toBe('1,235');
    expect(f.read(1.23456)).toBe(1.23456);
    expect(f.scrubSpeed).toBe(1);
  });

  it('shows a length in the unit and reads typing in the same unit, so that meters stay meters', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    const cm = numberFormatOf({ ...standard, lengthUnit: 'cm' }, 'en', { length: true, free: true });
    expect(cm.unit).toBe('cm');
    expect(cm.format(0.5)).toBe('50');
    expect(cm.format(1.234)).toBe('123.4');
    expect(cm.read(12.5)).toBe(0.125);
    const mm = numberFormatOf({ ...standard, lengthUnit: 'mm' }, 'en', { length: true, free: true });
    expect(mm.format(0.0625)).toBe('62.5');
    expect(mm.read(62.5)).toBe(0.0625);
    // Typing what is shown gives the value back (the round trip of a field).
    for (const meters of [0, 0.05, 0.123, 1, 2.5, -0.75]) {
      expect(cm.read(Number(cm.format(meters)))).toBeCloseTo(meters, 9);
      expect(mm.read(Number(mm.format(meters)))).toBeCloseTo(meters, 9);
    }
  });

  it('leaves fields that are not lengths, and Minecraft documents, in their own unit', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    const cm = { ...standard, lengthUnit: 'cm' } as const;
    expect(numberFormatOf(cm, 'en', { free: true }).format(0.5)).toBe('0.5');
    expect(numberFormatOf(cm, 'en', { length: true, free: false }).format(0.5)).toBe('0.5');
    expect(numberFormatOf(cm, 'en', { length: true, free: false }).unit).toBe('m');
  });

  it('shows the decimals asked for without rounding what is held', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    const two = numberFormatOf({ ...standard, numberDecimals: 2 }, 'en', { free: true });
    expect(two.format(1.23456)).toBe('1.23');
    expect(two.read(1.23456)).toBe(1.23456);
    expect(numberFormatOf({ ...standard, numberDecimals: 5 }, 'en', { free: true }).format(1.23456)).toBe('1.23456');
  });

  it('keeps the interface\'s own fields on the standard look', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    const odd = { numberDecimals: 1, lengthUnit: 'mm', scrubSpeed: 3 } as const;
    const f = numberFormatOf(odd, 'en', { length: true, free: true, plain: true });
    expect(f.format(0.125)).toBe('0.125');
    expect(f.scrubSpeed).toBe(1);
    expect(f.unit).toBe('m');
  });

  it('takes the drag sensitivity from the setting', async () => {
    const { numberFormatOf } = await import('./numberFormat');
    expect(numberFormatOf({ ...standard, scrubSpeed: 0.5 }, 'en').scrubSpeed).toBe(0.5);
  });
});
