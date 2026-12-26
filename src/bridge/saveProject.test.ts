// Saving through the editor: what counts as saved and which paths are written.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, useApp } from '../app/store';
import { createAppState } from '../core/state';

// The save-all code reaches the UI actions, which read the window size when they load.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

const written: { command: string; path: string }[] = [];
const suggested: string[] = [];
const titles: (string | undefined)[] = [];
let chosen: string | null = null;
/** The modification time the file on disk reports. */
let diskTime: number | null = null;
let duringWrite: () => Promise<unknown> = async () => {};

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { path: string }) => {
    // The time of the file (saving asks for it); not a write.
    if (command === 'project_file_times') return [diskTime];
    written.push({ command, path: args.path });
    await duringWrite();
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: async () => null,
  save: async (options: { defaultPath: string; title?: string }) => {
    suggested.push(options.defaultPath);
    titles.push(options.title);
    return chosen;
  },
}));

const { saveProject, saveImage } = await import('./files');
const { exportTexture } = await import('../ui/pixel/pixelActions');
const { saveAllDocuments, describeSaveResult } = await import('../ui/saveAll');
const { getT } = await import('../i18n');

const doc = () => selectActiveDoc(useApp.getState());
const cube = () => execute('scene.add_primitive', { type: 'cube' });

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  written.length = 0;
  suggested.length = 0;
  titles.length = 0;
  diskTime = null;
  chosen = null;
  duringWrite = async () => {};
});

describe('saveProject', () => {
  it('keeps changes made while the file is written unsaved', async () => {
    await cube();
    chosen = 'C:/a/b.tessel';
    duringWrite = cube;
    await expect(saveProject()).resolves.toBe(true);
    expect(doc()).toMatchObject({ dirty: true, filePath: 'C:/a/b.tessel' });
  });

  it('marks an unchanged document as saved', async () => {
    await cube();
    chosen = 'C:/a/b';
    await saveProject();
    expect(doc()).toMatchObject({ dirty: false, filePath: 'C:/a/b.tessel' });
  });

  it('writes to the document path without asking, whatever the case of the extension', async () => {
    await execute('document.mark_saved', { filePath: 'C:/a/B.TESSEL' });
    await saveProject();
    expect(suggested).toEqual([]);
    expect(written).toEqual([{ command: 'write_text_file', path: 'C:/a/B.TESSEL' }]);
  });

  it.each(['C:/pack/block.json', 'C:/a/scene.gltf', 'C:/a/fire.png.mcmeta', 'C:/a/tessel'])('never writes over %s', async (filePath) => {
    await execute('document.mark_saved', { filePath, name: 'chair' });
    await expect(saveProject()).resolves.toBe(false);
    expect(suggested).toEqual(['chair.tessel']);
    expect(written).toEqual([]);
  });
});

describe('saving a file that changed on disk when nobody can be asked (crash screen)', () => {
  /** A saved, unsaved-again document whose file was then changed by somebody else. */
  async function changedDocument() {
    await cube();
    chosen = 'C:/a/b.tessel';
    diskTime = 1;
    await saveProject();
    await cube();
    diskTime = 2;
    written.length = 0;
    suggested.length = 0;
    titles.length = 0;
  }

  it('offers a copy next to the file, with the question as title, and writes nothing if declined', async () => {
    await changedDocument();
    chosen = null;
    await expect(saveAllDocuments()).resolves.toMatchObject({ status: 'cancelled' });
    expect(suggested).toEqual([`C:/a/b (${getT().files.copySuffix}).tessel`]);
    expect(titles).toEqual([getT().dialogs.changedOnDiskTitle]);
    expect(written).toEqual([]);
  });

  it('never writes the changed file itself, even if the user picks it, and says so', async () => {
    await changedDocument();
    chosen = 'C:/a/b.tessel';
    await expect(saveProject({ saveAs: true, changedOnDisk: true })).rejects.toThrow(getT().files.changedFileKept);
    expect(written).toEqual([]);
    // Save All reports it as a failed save of that document.
    await expect(saveAllDocuments()).resolves.toMatchObject({ status: 'incomplete', failed: [{ name: 'b', message: getT().files.changedFileKept }] });
    expect(written).toEqual([]);
  });

  it('does not point to an Overwrite button, which the crash screen does not have', async () => {
    const { en } = await import('../i18n/en');
    const { de } = await import('../i18n/de');
    expect(en.files.changedFileKept).toContain('save again');
    expect(de.files.changedFileKept).toContain('erneut');
  });

  it('suggests the copy name in the language of the app', async () => {
    await changedDocument();
    const original = useApp.getState().preferences.language;
    try {
      for (const [language, word] of [['en', 'copy'], ['de', 'Kopie']] as const) {
        useApp.setState((app) => ({ preferences: { ...app.preferences, language } }));
        suggested.length = 0;
        chosen = null;
        await saveAllDocuments();
        expect(suggested).toEqual([`C:/a/b (${word}).tessel`]);
      }
    } finally {
      useApp.setState((app) => ({ preferences: { ...app.preferences, language: original } }));
    }
  });

  it('reports the copy instead of claiming the original file holds the work', async () => {
    await changedDocument();
    chosen = 'C:/a/b (copy).tessel';
    const result = await saveAllDocuments();
    expect(written).toEqual([{ command: 'write_text_file', path: 'C:/a/b (copy).tessel' }]);
    expect(result).toEqual({ status: 'saved', copies: ['b (b (copy).tessel)'] });
    expect(describeSaveResult(result, getT().crash)).toContain('b (copy).tessel');
    expect(doc().filePath).toBe('C:/a/b (copy).tessel');
  });
});

describe('saving over a file another tab shows', () => {
  it('detaches that tab, which keeps its content as unsaved, like the other save paths', async () => {
    const { toastManager } = await import('../ui/toast');
    const spy = vi.spyOn(toastManager, 'add').mockReturnValue('');
    await execute('document.mark_saved', { filePath: 'C:/a/b.tessel' });
    const shown = doc().id;
    const shownName = doc().name;
    await execute('document.new', {});
    const writer = doc().id;
    await cube();
    chosen = 'C:/A/B.tessel';
    await expect(saveProject()).resolves.toBe(true);
    expect(useApp.getState().docs[shown]).toMatchObject({ filePath: null, dirty: true });
    expect(useApp.getState().docs[writer]).toMatchObject({ filePath: 'C:/A/B.tessel', dirty: false });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ description: getT().projects.replacedText([shownName]) }));
    spy.mockRestore();
  });
});
