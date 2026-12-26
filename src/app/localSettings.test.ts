import { beforeEach, describe, expect, it, vi } from 'vitest';

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, String(value));
  removeItem = (key: string) => void this.data.delete(key);
}

let storage: MemoryStorage;

beforeEach(() => {
  vi.resetModules();
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
});

const load = () => import('./localSettings');

describe('the local settings', () => {
  it('start with the defaults', async () => {
    const { getLocal, defaultLocal } = await load();
    expect(getLocal()).toEqual(defaultLocal);
  });

  it('read what earlier versions stored under the keys they used', async () => {
    storage.setItem('tessel.parentMode', 'merge');
    storage.setItem('tessel.projects.cloneFolder', 'D:/clones');
    const { getLocal } = await load();
    expect(getLocal()).toMatchObject({ parentMode: 'merge', cloneFolder: 'D:/clones' });
  });

  it('ignore a stored value that does not fit', async () => {
    storage.setItem('tessel.parentMode', 'sideways');
    const { getLocal } = await load();
    expect(getLocal().parentMode).toBe('ask');
  });

  it('keep those keys when written: the old key holds the value, and no entry means the default', async () => {
    const { setLocal } = await load();
    setLocal({ parentMode: 'reference', cloneFolder: 'D:/x' });
    expect(storage.getItem('tessel.parentMode')).toBe('reference');
    expect(storage.getItem('tessel.projects.cloneFolder')).toBe('D:/x');
    setLocal({ parentMode: 'ask' });
    expect(storage.getItem('tessel.parentMode')).toBeNull();
    expect(JSON.parse(storage.getItem('tessel.local')!)).toEqual({});
  });

  it('store the new fields as one JSON text, only what differs from the default, and refuse what does not fit', async () => {
    const { getLocal, setLocal } = await load();
    setLocal({ confirmDelete: true, startup: 'recent', projectsFolder: 'D:/p', recentFiles: ['D:/a.tessel'] });
    expect(JSON.parse(storage.getItem('tessel.local')!)).toEqual({ confirmDelete: true, startup: 'recent', projectsFolder: 'D:/p', recentFiles: ['D:/a.tessel'] });
    setLocal({ startup: 'sideways' as never, recentFiles: 'x' as never, confirmDelete: false });
    expect(getLocal()).toMatchObject({ startup: 'recent', recentFiles: ['D:/a.tessel'], confirmDelete: false });
    expect(JSON.parse(storage.getItem('tessel.local')!)).not.toHaveProperty('confirmDelete');
  });

  it('keep the paths and the recent files out of what an export carries', async () => {
    const { pathFields } = await load();
    expect([...pathFields].sort()).toEqual(['cloneFolder', 'exportFolder', 'imageFolder', 'projectsFolder', 'recentFiles']);
  });

  it('refuse values that do not fit and reset to the defaults', async () => {
    const { getLocal, setLocal, resetLocal } = await load();
    setLocal({ parentMode: 'nonsense' as never, cloneFolder: 'D:/y' });
    expect(getLocal()).toMatchObject({ parentMode: 'ask', cloneFolder: 'D:/y' });
    resetLocal(['cloneFolder']);
    expect(getLocal().cloneFolder).toBe('');
  });

  it('are not reachable by any command', async () => {
    const { commands } = await import('../core/commands');
    const text = commands.map((c) => `${c.id} ${c.description}`).join(' ');
    for (const key of ['tessel.local', 'tessel.parentMode', 'tessel.projects.cloneFolder']) expect(text).not.toContain(key);
    // No module of core (where the commands are) or of app (the stores the commands run against) reads the store or its keys.
    const { readdirSync, readFileSync } = await import('node:fs');
    for (const dir of ['src/core', 'src/app']) {
      const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'localSettings.ts');
      for (const file of files) expect(readFileSync(`${dir}/${file}`, 'utf8'), `${dir}/${file}`).not.toMatch(/localSettings|tessel\.local|tessel\.parentMode|tessel\.projects\.cloneFolder/);
    }
  });
});
