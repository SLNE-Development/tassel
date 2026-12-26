// Save All with a linked texture whose library file was skipped: the painting is not silently marked saved by a second save.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLibrary, png } from '../core/libraryTesting';
import { activeDoc, createAppState } from '../core/state';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let writes = 0;
/** Runs while the project file is written. */
let duringWrite: () => Promise<void> = async () => {};
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { paths?: string[] }) => {
    if (command === 'project_file_times') return args.paths ? args.paths.map(() => null) : [null];
    if (command === 'write_text_file') {
      writes++;
      await duringWrite();
    }
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => null, save: async () => 'C:/a/b.tessel' }));
vi.mock('./toast', () => ({ notifyInfo: vi.fn(), notifySuccess: vi.fn(), notifyError: vi.fn() }));

const { execute, services, useApp } = await import('../app/store');
const { saveAllDocuments, describeSaveResult } = await import('./saveAll');
const { mayQuitAfterSave } = await import('./closeGuard');
const { getT } = await import('../i18n');

const location = 'surf_textures:block/rock';
const ROCK = png(16, 16, 1);
const NEW = png(16, 16, 5);
const PAINTED = png(16, 16, 3);
let lib: FakeLibrary;

beforeEach(() => {
  writes = 0;
  duringWrite = async () => {};
  lib = new FakeLibrary();
  lib.put(location, ROCK);
  services.textureLibrary = lib;
  useApp.setState(createAppState(), true);
});

/** A saved document with a linked texture, painted after a teammate's pull changed the library file. */
async function paintedOverNewerFile() {
  const id = (await execute('texture.add_from_library', { location })) as { id: string };
  const doc = activeDoc(useApp.getState());
  await execute('document.mark_saved', { id: doc.id, filePath: 'C:/a/b.tessel' });
  lib.put(location, NEW);
  useApp.setState((app) => {
    const current = app.docs[doc.id];
    const texture = { ...current.state.textures[id.id], data: PAINTED };
    return { docs: { ...app.docs, [doc.id]: { ...current, dirty: true, state: { ...current.state, textures: { ...current.state.textures, [id.id]: texture } } } } };
  });
  return doc.id;
}

describe('saveAllDocuments with a skipped library painting', () => {
  it('saves once, leaves the document unsaved and names the texture', async () => {
    const id = await paintedOverNewerFile();
    const result = await saveAllDocuments();
    expect(writes).toBe(1);
    expect(useApp.getState().docs[id].dirty).toBe(true);
    expect(result).toMatchObject({ status: 'incomplete', failed: [], unsaved: ['b'], textures: [], keptUnsaved: [{ name: 'b', textures: [expect.stringContaining('rock')] }] });
    expect(mayQuitAfterSave(result, [], [])).toBe(false);
    const { en } = await import('../i18n/en');
    const { de } = await import('../i18n/de');
    for (const [texts, label] of [[en.crash, 'Write to the library file'], [de.crash, 'In die Bibliotheksdatei schreiben']] as const) {
      const message = describeSaveResult(result, texts);
      expect(message).toContain('rock');
      expect(message).toContain(label);
    }
    expect(describeSaveResult(result, getT().crash)).toContain('rock');
    expect(lib.files.get(location)!.data).toBe(NEW);
  });

  it('stays unsaved and incomplete on a second Save All (a second click), until the painting is written', async () => {
    const id = await paintedOverNewerFile();
    await saveAllDocuments();
    for (let click = 0; click < 2; click++) {
      const again = await saveAllDocuments();
      expect(again).toMatchObject({ status: 'incomplete', unsaved: ['b'], keptUnsaved: [{ name: 'b' }] });
      expect(useApp.getState().docs[id].dirty).toBe(true);
    }
    await execute('library.save_texture', { id: Object.keys(useApp.getState().docs[id].state.textures)[0] });
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'saved' });
    expect(useApp.getState().docs[id].dirty).toBe(false);
  });

  it('saves a document that changed while saving once more, as before', async () => {
    await execute('scene.add_primitive', { type: 'cube' });
    const id = activeDoc(useApp.getState()).id;
    await execute('document.mark_saved', { id, filePath: 'C:/a/b.tessel' });
    await execute('scene.add_primitive', { type: 'cube' });
    expect(useApp.getState().docs[id].dirty).toBe(true);
    let changed = false;
    duringWrite = async () => {
      if (changed) return;
      changed = true;
      await execute('scene.add_primitive', { type: 'cube' });
    };
    await expect(saveAllDocuments()).resolves.toEqual({ status: 'saved' });
    expect(writes).toBe(2);
    expect(useApp.getState().docs[id].dirty).toBe(false);
  });
});

describe('the notices for skipped library painting', () => {
  it('say that the library file replaces the painting when the file is opened, unless it is written to the library', async () => {
    const { en } = await import('../i18n/en');
    const { de } = await import('../i18n/de');
    const items = [{ location }];
    for (const text of [en.library.differsKept(location), en.library.notWritten(items)]) {
      expect(text).toContain('replaces your image the next time this document is opened');
      expect(text).toContain('Write to the library file');
    }
    for (const text of [de.library.differsKept(location), de.library.notWritten(items)]) {
      expect(text).toContain('nächste Mal geöffnet');
      expect(text).toContain('In die Bibliotheksdatei schreiben');
    }
  });
});
