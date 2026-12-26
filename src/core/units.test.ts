import { describe, expect, it } from 'vitest';
import { formatDecimals, fromDisplayLength, lengthUnits, tidy, toDisplayLength } from './units';

describe('length units', () => {
  it('show meters in centimetres and millimetres', () => {
    expect(toDisplayLength(1.5, 'm')).toBe(1.5);
    expect(toDisplayLength(1.5, 'cm')).toBe(150);
    expect(toDisplayLength(0.25, 'mm')).toBe(250);
  });

  it('turn what is typed back into the same meters', () => {
    expect(fromDisplayLength(5, 'cm')).toBe(0.05);
    expect(fromDisplayLength(12.3, 'cm')).toBe(0.123);
    expect(fromDisplayLength(1234, 'mm')).toBe(1.234);
    // Meters are taken exactly as typed.
    expect(fromDisplayLength(0.1 + 0.2, 'm')).toBe(0.1 + 0.2);
  });

  it('round-trip a value through every unit', () => {
    for (const unit of lengthUnits) {
      for (const meters of [0, 0.001, 0.0625, 0.3, 1, 2.5, 123.456, -0.75]) {
        expect(fromDisplayLength(toDisplayLength(meters, unit), unit)).toBeCloseTo(meters, 10);
      }
    }
  });
});

describe('number formatting', () => {
  it('keeps three decimals, and six for tiny values, by default', () => {
    expect(formatDecimals(1.23456, 'en')).toBe('1.235');
    expect(formatDecimals(0.0001, 'en')).toBe('0.0001');
    expect(formatDecimals(2, 'en')).toBe('2');
    expect(formatDecimals(0.1 + 0.2, 'en')).toBe('0.3');
    expect(formatDecimals(-0, 'en')).toBe('0');
  });

  it('shows as many decimals as asked and uses the locale', () => {
    expect(formatDecimals(1.23456, 'en', 1)).toBe('1.2');
    expect(formatDecimals(1.23456, 'de', 2)).toBe('1,23');
    expect(formatDecimals(1.23456, 'en', 5)).toBe('1.23456');
    // A value that would show as 0 keeps its digits.
    expect(formatDecimals(0.004, 'en', 1)).toBe('0.004');
  });

  it('cuts float noise of a computed value', () => {
    expect(tidy(0.1 + 0.2)).toBe(0.3);
    expect(tidy(-0.0000001)).toBe(0);
    expect(tidy(1.5)).toBe(1.5);
  });
});
