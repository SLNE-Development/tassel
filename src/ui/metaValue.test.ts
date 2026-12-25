import { describe, expect, it } from 'vitest';
import { metaChange, parseMetaValue } from './metaValue';

describe('parseMetaValue', () => {
  it('turns only canonical numbers into numbers', () => {
    expect(parseMetaValue('42')).toBe(42);
    expect(parseMetaValue('-1.5')).toBe(-1.5);
    expect(parseMetaValue('01067')).toBe('01067');
    expect(parseMetaValue('1e3')).toBe('1e3');
    expect(parseMetaValue('0x10')).toBe('0x10');
    expect(parseMetaValue('1.0')).toBe('1.0');
  });

  it('keeps booleans and text', () => {
    expect(parseMetaValue('true')).toBe(true);
    expect(parseMetaValue('false')).toBe(false);
    expect(parseMetaValue('hello')).toBe('hello');
    expect(parseMetaValue('')).toBe('');
  });
});

describe('metaChange', () => {
  it('reports nothing when the text is the displayed value', () => {
    expect(metaChange('01067', '01067')).toBeUndefined();
    expect(metaChange('5', 5)).toBeUndefined();
  });

  it('reports the parsed value otherwise', () => {
    expect(metaChange('6', 5)).toEqual({ value: 6 });
    expect(metaChange('true', 'x')).toEqual({ value: true });
  });
});
