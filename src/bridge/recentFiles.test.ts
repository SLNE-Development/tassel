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
    expect(pushRecent(['b.lowpo', 'a.lowpo'], 'c.lowpo')).toEqual(['c.lowpo', 'b.lowpo', 'a.lowpo']);
    expect(pushRecent(['b.lowpo', 'a.lowpo'], 'a.lowpo')).toEqual(['a.lowpo', 'b.lowpo']);
    expect(pushRecent(['b.lowpo', 'a.lowpo'], 'c.lowpo', 2)).toEqual(['c.lowpo', 'b.lowpo']);
    // The same file written another way.
    expect(pushRecent(['D:\\x\\A.lowpo'], 'd:/x/a.lowpo')).toEqual(['d:/x/a.lowpo']);
  });

  it('remembers project files only, newest first', async () => {
    const { noteRecentFile } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    noteRecentFile('D:/a.lowpo');
    noteRecentFile('D:/model.json');
    noteRecentFile('D:/b.lowpo');
    noteRecentFile('D:/a.lowpo');
    expect(getLocal().recentFiles).toEqual(['D:/a.lowpo', 'D:/b.lowpo']);
  });

  it('forgets a file', async () => {
    const { noteRecentFile, forgetRecentFile } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    noteRecentFile('D:/a.lowpo');
    noteRecentFile('D:/b.lowpo');
    forgetRecentFile('d:/A.lowpo');
    expect(getLocal().recentFiles).toEqual(['D:/b.lowpo']);
  });

  it('notes the path a document gets when it is saved or opened', async () => {
    const { useApp, execute } = await import('../app/store');
    const { startRecentTracking } = await import('./recentFiles');
    const { getLocal } = await import('../app/localSettings');
    const stop = startRecentTracking();
    await execute('document.new', {});
    expect(getLocal().recentFiles).toEqual([]);
    const id = useApp.getState().activeDocId;
    await execute('document.mark_saved', { id, filePath: 'D:/saved.lowpo', name: 'saved' });
    expect(getLocal().recentFiles).toEqual(['D:/saved.lowpo']);
    // Changing the document does not note it again.
    await execute('scene.add_primitive', { type: 'cube' });
    expect(getLocal().recentFiles).toEqual(['D:/saved.lowpo']);
    stop();
  });

  it('moves a file to the front when it is saved again or shown again, though no document got a new path', async () => {
    const { useApp, execute } = await import('../app/store');
    const { noteRecentFile } = await import('./recentFiles');
    const { openOrActivate } = await import('./openFile');
    const { getLocal } = await import('../app/localSettings');
    await execute('document.new', {});
    const id = useApp.getState().activeDocId;
    await execute('document.mark_saved', { id, filePath: 'D:/first.lowpo', name: 'first' });
    noteRecentFile('D:/first.lowpo');
    noteRecentFile('D:/second.lowpo');
    expect(getLocal().recentFiles).toEqual(['D:/second.lowpo', 'D:/first.lowpo']);
    // A save (bridge/files.ts) notes the path it wrote.
    noteRecentFile('D:/first.lowpo');
    expect(getLocal().recentFiles).toEqual(['D:/first.lowpo', 'D:/second.lowpo']);
    // Showing the tab of an open file counts too.
    noteRecentFile('D:/second.lowpo');
    await openOrActivate('D:/first.lowpo', async () => '', { name: 'first' });
    expect(getLocal().recentFiles).toEqual(['D:/first.lowpo', 'D:/second.lowpo']);
  });
});

describe('a file that cannot be read at start', () => {
  it('is told apart: gone, or something else', async () => {
    const { isMissingFile } = await import('./recentFiles');
    expect(isMissingFile('Could not read "D:/a.lowpo": The system cannot find the file specified. (os error 2)')).toBe(true);
    expect(isMissingFile(new Error('Could not read "/a.lowpo": No such file or directory (os error 2)'))).toBe(true);
    expect(isMissingFile('Could not read "D:/a.lowpo": Access is denied. (os error 5)')).toBe(false);
    expect(isMissingFile('Could not read "D:/a.lowpo": it is not valid UTF-8 text')).toBe(false);
  });
});

describe('what happens at start', () => {
  const deps = () => {
    const opened: string[] = [];
    const errors: string[] = [];
    const lists: string[][] = [];
    let dialog = 0;
    return {
      opened,
      errors,
      lists,
      dialogs: () => dialog,
      deps: {
        open: async (path: string) => {
          if (path.includes('gone')) throw new Error('No such file or directory (os error 2)');
          if (path.includes('broken')) throw new Error('it is not valid UTF-8 text');
          opened.push(path);
        },
        openNewModelDialog: () => void dialog++,
        setList: (list: string[]) => void lists.push(list),
        onError: (path: string) => void errors.push(path),
      },
    };
  };

  it('shows nothing extra for "empty"', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('empty', ['a.lowpo'], d.deps)).toBe(0);
    expect(d.opened).toEqual([]);
    expect(d.dialogs()).toBe(0);
  });

  it('opens the new-model dialog', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    await applyStartBehaviour('newModel', ['a.lowpo'], d.deps);
    expect(d.dialogs()).toBe(1);
    expect(d.opened).toEqual([]);
  });

  it('opens three files, older ones taking the place of those that are gone, and shows the newest', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    const opened = await applyStartBehaviour('recent', ['d.lowpo', 'gone.lowpo', 'c.lowpo', 'b.lowpo', 'a.lowpo'], d.deps);
    expect(opened).toBe(3);
    // The newest again at the end, so that its tab is the shown one.
    expect(d.opened).toEqual(['d.lowpo', 'c.lowpo', 'b.lowpo', 'd.lowpo']);
    // The list keeps its order; the file that is gone leaves it.
    expect(d.lists).toEqual([['d.lowpo', 'c.lowpo', 'b.lowpo', 'a.lowpo']]);
    expect(d.errors).toEqual([]);
  });

  it('tells a file that failed for another reason and keeps it in the list', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    const opened = await applyStartBehaviour('recent', ['broken.lowpo', 'a.lowpo'], d.deps);
    expect(opened).toBe(1);
    expect(d.errors).toEqual(['broken.lowpo']);
    expect(d.lists).toEqual([['broken.lowpo', 'a.lowpo']]);
  });

  it('opens fewer when fewer exist', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('recent', ['gone.lowpo', 'a.lowpo'], d.deps)).toBe(1);
    expect(d.opened).toEqual(['a.lowpo']);
  });

  it('does nothing without recent files', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('recent', [], d.deps)).toBe(0);
  });
});
