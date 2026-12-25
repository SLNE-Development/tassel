import { describe, expect, it } from 'vitest';
import { isRepeatedClick, isRepeatedKey } from './repeatedInput';

describe('input left over from the previous question', () => {
  it('is every click of a multiple click but the first', () => {
    // 0 is a click made with the keyboard.
    expect([0, 1, 2, 3].map((detail) => isRepeatedClick({ detail }))).toEqual([false, false, true, true]);
  });

  it('is the auto repeat of Enter and Escape, not a new press or the repeat of other keys', () => {
    for (const key of ['Enter', 'Escape']) expect([isRepeatedKey({ key, repeat: false }), isRepeatedKey({ key, repeat: true })]).toEqual([false, true]);
    expect(isRepeatedKey({ key: 'Tab', repeat: true })).toBe(false);
  });
});
