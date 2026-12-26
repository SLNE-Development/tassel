import { beforeEach, describe, expect, it, vi } from 'vitest';

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, String(value));
  removeItem = (key: string) => void this.data.delete(key);
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('localStorage', new MemoryStorage());
});

describe('where the file dialogs start', () => {
  it('puts a name into a folder with the separator the folder uses', async () => {
    const { inFolder } = await import('./dialogPaths');
    expect(inFolder('D:\\Projects', 'house.tessel')).toBe('D:\\Projects\\house.tessel');
    expect(inFolder('D:\\Projects\\', 'house.tessel')).toBe('D:\\Projects\\house.tessel');
    expect(inFolder('/home/user/models/', 'house.tessel')).toBe('/home/user/models/house.tessel');
    expect(inFolder('D:/Projects', 'house.tessel')).toBe('D:/Projects/house.tessel');
    expect(inFolder('  ', 'house.tessel')).toBe('house.tessel');
  });

  it('suggest the bare name while no folder is set, as the dialogs always did', async () => {
    const { savePath, openPath } = await import('./dialogPaths');
    expect(savePath('projectsFolder', 'house.tessel')).toBe('house.tessel');
    expect(savePath('exportFolder', 'house.glb')).toBe('house.glb');
    expect(savePath('imageFolder', 'render.png')).toBe('render.png');
    expect(openPath('projectsFolder')).toBeUndefined();
  });

  it('use the folder of the kind of dialog', async () => {
    const { setLocal } = await import('../app/localSettings');
    const { savePath, openPath } = await import('./dialogPaths');
    setLocal({ projectsFolder: 'D:\\Projects', exportFolder: 'D:\\Exports', imageFolder: 'D:\\Pictures' });
    expect(savePath('projectsFolder', 'house.tessel')).toBe('D:\\Projects\\house.tessel');
    expect(savePath('exportFolder', 'house.glb')).toBe('D:\\Exports\\house.glb');
    expect(savePath('imageFolder', 'render.png')).toBe('D:\\Pictures\\render.png');
    expect(openPath('projectsFolder')).toBe('D:\\Projects');
    expect(openPath('imageFolder')).toBe('D:\\Pictures');
  });
});
