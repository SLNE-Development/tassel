import { afterEach, describe, expect, it, vi } from 'vitest';

// Loads keymap.ts anew with a stored value, as at app start.
async function start(stored: string | null) {
  const items = new Map<string, string>(stored === null ? [] : [['tessel.keymap', stored]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  });
  vi.resetModules();
  return { items, keymap: await import('./keymap') };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// What 0.3.0 wrote.
const stored = { 'view.frame': ['F', 'NumpadDecimal', 'Ctrl++'], 'render.open': ['Ctrl+Shift+R', 'Ctrl+Alt+R'], 'activity.toggle': [] };

describe('the stored shortcuts', () => {
  it('load at start, the plus key included', async () => {
    const { keymap } = await start(JSON.stringify(stored));
    expect(keymap.useKeymap.getState().overrides).toEqual(stored);
  });

  it('are kept when another shortcut is recorded', async () => {
    const { items, keymap } = await start(JSON.stringify(stored));
    keymap.setActionKeys('edit.group', ['Ctrl+B']);
    expect(JSON.parse(items.get('tessel.keymap')!)).toEqual({ ...stored, 'edit.group': ['Ctrl+B'] });
    expect(items.size).toBe(1);
  });

  it.each(['{"view.frame":["F"', '[1,2]', 'null'])('keeps a broken value %s aside instead of losing it', async (broken) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { items, keymap } = await start(broken);
    expect(keymap.useKeymap.getState().overrides).toEqual({});
    // Nothing is written just because the app started.
    expect([...items]).toEqual([['tessel.keymap', broken]]);
    keymap.setActionKeys('edit.group', ['Ctrl+B']);
    expect(items.get('tessel.keymap.broken')).toBe(broken);
    expect(JSON.parse(items.get('tessel.keymap')!)).toEqual({ 'edit.group': ['Ctrl+B'] });
    keymap.resetKeymap();
    expect(items.get('tessel.keymap.broken')).toBe(broken);
  });

  it('does not replace the first backup with a second unreadable value', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = await start('{first');
    first.keymap.setActionKeys('edit.group', ['Ctrl+B']);
    first.items.set('tessel.keymap', '{second');
    vi.resetModules();
    const keymap = await import('./keymap');
    keymap.setActionKeys('edit.group', ['Ctrl+B']);
    expect(first.items.get('tessel.keymap.broken')).toBe('{first');
    expect(first.items.get('tessel.keymap.broken.2')).toBe('{second');
  });

  it('starts with no shortcuts when storage is blocked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    vi.resetModules();
    const keymap = await import('./keymap');
    expect(keymap.useKeymap.getState().overrides).toEqual({});
  });
});
