import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let historyAction: (typeof import('./ScrubField'))['historyAction'];
let keymap: typeof import('./keymap');

let fieldHistoryAction: (typeof import('./ScrubField'))['fieldHistoryAction'];

beforeAll(async () => {
  ({ historyAction, fieldHistoryAction } = await import('./ScrubField'));
  keymap = await import('./keymap');
});

afterEach(() => keymap.resetKeymap());

const key = (k: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods }) as KeyboardEvent;

describe('fieldHistoryAction', () => {
  const undo = key('z', 'KeyZ', { ctrlKey: true });
  it('hands undo to the document with no draft outside a modal dialog', () => {
    expect(fieldHistoryAction(null, undo, false)).toBe('edit.undo');
  });
  it('leaves the key to the browser while a modal dialog is open', () => {
    expect(fieldHistoryAction(null, undo, true)).toBeNull();
  });
  it('asks the modal check lazily, only for a history key', () => {
    const modal = vi.fn(() => false);
    expect(fieldHistoryAction(null, key('a', 'KeyA'), modal)).toBeNull();
    expect(modal).not.toHaveBeenCalled();
    expect(fieldHistoryAction(null, undo, modal)).toBe('edit.undo');
    expect(modal).toHaveBeenCalledTimes(1);
  });
  it('leaves the key to the input while a draft is open', () => {
    expect(fieldHistoryAction('1,5', undo, false)).toBeNull();
  });
});

describe('historyAction', () => {
  it('maps the default undo and redo keys', () => {
    expect(historyAction(key('z', 'KeyZ', { ctrlKey: true }))).toBe('edit.undo');
    expect(historyAction(key('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }))).toBe('edit.redo');
    expect(historyAction(key('y', 'KeyY', { ctrlKey: true }))).toBe('edit.redo');
  });

  it('ignores everything else', () => {
    expect(historyAction(key('z', 'KeyZ'))).toBeNull();
    expect(historyAction(key('a', 'KeyA', { ctrlKey: true }))).toBeNull();
  });

  it('follows the keymap overrides', () => {
    keymap.setActionKeys('edit.undo', ['Ctrl+U']);
    expect(historyAction(key('u', 'KeyU', { ctrlKey: true }))).toBe('edit.undo');
    expect(historyAction(key('z', 'KeyZ', { ctrlKey: true }))).toBeNull();
  });
});
