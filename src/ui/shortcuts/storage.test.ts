import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from './testKit';

// Loads the modules anew with what is stored, as at app start.
async function start(stored: Record<string, string>) {
  const storage = memoryStorage(stored);
  vi.stubGlobal('localStorage', storage);
  vi.resetModules();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return { items: storage.items, keymap: await import('../keymap'), own: await import('./ownCommands') };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const entry = { id: 'own:a', title: 'Cube', command: 'scene.add_primitive', params: { type: 'cube' } };

describe('stored values that cannot be read', () => {
  it.each(['{"nope"', '{}', '[{"id":"bad"}]'])('keeps the own commands %s aside, next to an earlier backup', async (broken) => {
    const { items, own } = await start({ 'lowpo.commands': broken, 'lowpo.commands.broken': 'older' });
    expect(own.useOwnCommands.getState().commands).toEqual([]);
    expect(items.get('lowpo.commands')).toBe(broken);
    own.setOwnCommands([entry]);
    expect(items.get('lowpo.commands.broken')).toBe('older');
    expect(items.get('lowpo.commands.broken.2')).toBe(broken);
  });

  it('keeps an unknown preset aside instead of overwriting it', async () => {
    const { items, keymap } = await start({ 'lowpo.keymap.preset': 'maya' });
    expect(keymap.useKeymap.getState().preset).toBe('lowpo');
    expect(items.size).toBe(1);
    keymap.setPreset('blender');
    expect(items.get('lowpo.keymap.preset')).toBe('blender');
    expect(items.get('lowpo.keymap.preset.broken')).toBe('maya');
  });

  it('loads what is stored', async () => {
    const { keymap, own } = await start({ 'lowpo.commands': JSON.stringify([entry]), 'lowpo.keymap.preset': 'blender' });
    expect(own.useOwnCommands.getState().commands).toEqual([entry]);
    expect(keymap.useKeymap.getState().preset).toBe('blender');
  });
});
