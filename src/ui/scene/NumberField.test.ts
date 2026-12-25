import { describe, expect, it } from 'vitest';
import { parseNumberText } from './NumberField';

describe('parseNumberText (#316)', () => {
  it('reads decimals below 1 as typed', () => {
    expect(parseNumberText('0.5')).toBe(0.5);
    expect(parseNumberText('0,5')).toBe(0.5);
    expect(parseNumberText('200')).toBe(200);
  });

  it('rejects text that is not a number and empty text unless allowed', () => {
    expect(parseNumberText('')).toBeNull();
    expect(parseNumberText('abc')).toBeNull();
    expect(parseNumberText('', { allowEmpty: true })).toBe('empty');
  });

  it('raises the value to the minimum', () => {
    expect(parseNumberText('0', { min: 1 })).toBe(1);
    expect(parseNumberText('0.001', { min: 0.01 })).toBe(0.01);
  });
});
