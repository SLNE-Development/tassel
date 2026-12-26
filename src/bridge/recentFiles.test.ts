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

  it('moves a file to the front when it is saved again or shown again, though no document got a new path', async () => {
    const { useApp, execute } = await import('../app/store');
    const { noteRecentFile } = await import('./recentFiles');
    const { openOrActivate } = await import('./openFile');
    const { getLocal } = await import('../app/localSettings');
    await execute('document.new', {});
    const id = useApp.getState().activeDocId;
    await execute('document.mark_saved', { id, filePath: 'D:/first.tessel', name: 'first' });
    noteRecentFile('D:/first.tessel');
    noteRecentFile('D:/second.tessel');
    expect(getLocal().recentFiles).toEqual(['D:/second.tessel', 'D:/first.tessel']);
    // A save (bridge/files.ts) notes the path it wrote.
    noteRecentFile('D:/first.tessel');
    expect(getLocal().recentFiles).toEqual(['D:/first.tessel', 'D:/second.tessel']);
    // Showing the tab of an open file counts too.
    noteRecentFile('D:/second.tessel');
    await openOrActivate('D:/first.tessel', async () => '', { name: 'first' });
    expect(getLocal().recentFiles).toEqual(['D:/first.tessel', 'D:/second.tessel']);
  });
});

describe('a file that cannot be read at start', () => {
  it('is told apart: gone, or something else', async () => {
    const { isMissingFile } = await import('./recentFiles');
    expect(isMissingFile('Could not read "D:/a.tessel": The system cannot find the file specified. (os error 2)')).toBe(true);
    expect(isMissingFile(new Error('Could not read "/a.tessel": No such file or directory (os error 2)'))).toBe(true);
    expect(isMissingFile('Could not read "D:/a.tessel": Access is denied. (os error 5)')).toBe(false);
    expect(isMissingFile('Could not read "D:/a.tessel": it is not valid UTF-8 text')).toBe(false);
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

  it('opens three files, older ones taking the place of those that are gone, and shows the newest', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    const opened = await applyStartBehaviour('recent', ['d.tessel', 'gone.tessel', 'c.tessel', 'b.tessel', 'a.tessel'], d.deps);
    expect(opened).toBe(3);
    // The newest again at the end, so that its tab is the shown one.
    expect(d.opened).toEqual(['d.tessel', 'c.tessel', 'b.tessel', 'd.tessel']);
    // The list keeps its order; the file that is gone leaves it.
    expect(d.lists).toEqual([['d.tessel', 'c.tessel', 'b.tessel', 'a.tessel']]);
    expect(d.errors).toEqual([]);
  });

  it('tells a file that failed for another reason and keeps it in the list', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    const opened = await applyStartBehaviour('recent', ['broken.tessel', 'a.tessel'], d.deps);
    expect(opened).toBe(1);
    expect(d.errors).toEqual(['broken.tessel']);
    expect(d.lists).toEqual([['broken.tessel', 'a.tessel']]);
  });

  it('opens fewer when fewer exist', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('recent', ['gone.tessel', 'a.tessel'], d.deps)).toBe(1);
    expect(d.opened).toEqual(['a.tessel']);
  });

  it('does nothing without recent files', async () => {
    const { applyStartBehaviour } = await import('./recentFiles');
    const d = deps();
    expect(await applyStartBehaviour('recent', [], d.deps)).toBe(0);
  });
});
