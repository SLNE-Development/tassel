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

describe('the list of recent files', () => {
  it('puts a file first, once, and keeps only the newest', async () => {
    const { pushRecent } = await import('./recentFiles');
    expect(pushRecent(['b.tessel', 'a.tessel'], 'c.tessel')).toEqual(['c.tessel', 'b.tessel', 'a.tessel']);
    expect(pushRecent(['b.tessel', 'a.tessel'], 'a.tessel')).toEqual(['a.tessel', 'b.tessel']);
    expect(pushRecent(['b.tessel', 'a.tessel'], 'c.tessel', 2)).toEqual(['c.tessel', 'b.tessel']);
    // The same file written another way.
    expect(pushRecent(['D:\\x\\A.tessel'], 'd:/x/a.tessel')).toEqual(['d:/x/a.tessel']);
  });

  it('remembers project files only, newest first', async () => {
    const { noteRecentFile } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    noteRecentFile('D:/a.tessel');
    noteRecentFile('D:/model.json');
    noteRecentFile('D:/b.tessel');
    noteRecentFile('D:/a.tessel');
    expect(getLocal().recentFiles).toEqual(['D:/a.tessel', 'D:/b.tessel']);
  });

  it('forgets a file', async () => {
    const { noteRecentFile, forgetRecentFile } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    noteRecentFile('D:/a.tessel');
    noteRecentFile('D:/b.tessel');
    forgetRecentFile('d:/A.tessel');
    expect(getLocal().recentFiles).toEqual(['D:/b.tessel']);
  });

  it('notes the path a document gets when it is saved or opened', async () => {
    const { useApp, execute } = await import('../app/store');
    const { startRecentTracking } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    const stop = startRecentTracking();
    await execute('document.new', {});
    expect(getLocal().recentFiles).toEqual([]);
    const id = useApp.getState().activeDocId;
    await execute('document.mark_saved', { id, filePath: 'D:/saved.tessel', name: 'saved' });
    expect(getLocal().recentFiles).toEqual(['D:/saved.tessel']);
    // Changing the document does not note it again.
    await execute('scene.add_primitive', { type: 'cube' });
    expect(getLocal().recentFiles).toEqual(['D:/saved.tessel']);
    stop();
  });
});

describe('what happens at start', () => {
  const deps = () => {
    const opened: string[] = [];
    const missing: string[] = [];
    let dialog = 0;
    return {
      opened,
      missing,
      dialogs: () => dialog,
      deps: {
        open: async (path: string) => {
          if (path.includes('gone')) throw new Error('gone');
          opened.push(path);
        },
        openNewModelDialog: () => void dialog++,
        onMissing: (path: string) => void missing.push(path),
      },
    };
  };

  it('shows nothing extra for "empty"', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('empty', ['a.tessel'], d.deps)).toBe(0);
    expect(d.opened).toEqual([]);
    expect(d.dialogs()).toBe(0);
  });

  it('opens the new-model dialog', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    await applyStartBehaviour('newModel', ['a.tessel'], d.deps);
    expect(d.dialogs()).toBe(1);
    expect(d.opened).toEqual([]);
  });

  it('opens the newest recent files that still exist, oldest first so that the newest ends up in front', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    const opened = await applyStartBehaviour('recent', ['d.tessel', 'gone.tessel', 'b.tessel', 'a.tessel'], d.deps);
    // Only the three newest are tried; the one that is gone is dropped from the list.
    expect(d.opened).toEqual(['b.tessel', 'd.tessel']);
    expect(opened).toBe(2);
    expect(d.missing).toEqual(['gone.tessel']);
  });

  it('does nothing without recent files', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('recent', [], d.deps)).toBe(0);
  });
});
