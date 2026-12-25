import { describe, expect, it, vi } from 'vitest';
import { keepsNativeMenu, suppressNativeMenu } from './nativeMenu';

/** An element that matches the selector list when one of its parts is `matching`. */
const element = (matching: string | null) => ({ closest: (selector: string) => (matching && selector.split(', ').includes(matching) ? {} : null) });

describe('keepsNativeMenu', () => {
  it('keeps the menu of text fields, for cut, copy and paste', () => {
    for (const field of ['textarea', 'input:not([type])', 'input[type="text"]', 'input[type="number"]', '[contenteditable]:not([contenteditable="false"])']) {
      expect(keepsNativeMenu(element(field) as unknown as EventTarget), field).toBe(true);
    }
  });

  it('suppresses it everywhere else, also on controls that are no text field', () => {
    for (const other of [null, 'input[type="checkbox"]', 'input[type="range"]', 'button', 'select']) {
      expect(keepsNativeMenu(element(other) as unknown as EventTarget), String(other)).toBe(false);
    }
    expect(keepsNativeMenu(null)).toBe(false);
  });
});

describe('suppressNativeMenu', () => {
  it('only prevents the default, so the app menus still open', () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    suppressNativeMenu({ target: element(null), preventDefault, stopPropagation } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).not.toHaveBeenCalled();
    suppressNativeMenu({ target: element('textarea'), preventDefault, stopPropagation } as unknown as Event);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});
