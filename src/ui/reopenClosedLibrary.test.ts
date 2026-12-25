// Ctrl+Shift+T: saving the reopened tab does not write its older linked pixels over a newer library file (#123).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLibrary, png } from '../core/libraryTesting';
import { activeDoc, createAppState } from '../core/state';

const disk = new Map<string, string>();

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { path?: string; paths?: string[] }) => {
    if (command === 'project_file_times') return args.paths!.map(() => null);
    if (command !== 'read_linked_text_file') throw new Error(`unexpected ${command}`);
    const text = disk.get(args.path!);
    if (text === undefined) throw new Error(`cannot read ${args.path}`);
    return text;
  },
}));

const { execute, services, useApp } = await import('../app/store');
const { installShellWatch, reopenClosed } = await import('./shellState');
installShellWatch();

const PATH = 'C:/a.tessel';
const location = 'surf_textures:block/rock';
const ROCK = png(16, 16, 1);
const NEW = png(16, 16, 5);
const current = () => activeDoc(useApp.getState());

let lib: FakeLibrary;

async function save() {
  const { id, json, revision } = (await execute('document.serialize', { compact: true })) as { id: string; json: string; revision: string };
  disk.set(PATH, json);
  return (await execute('document.mark_saved', { id, filePath: PATH, revision })) as { library?: { written: unknown[]; skipped?: unknown[] } };
}

beforeEach(() => {
  disk.clear();
  lib = new FakeLibrary();
  lib.put(location, ROCK);
  services.textureLibrary = lib;
  useApp.setState(createAppState(), true);
});

describe('a reopened tab with a linked texture', () => {
  it('does not write its older pixels over a library file that changed while it was closed', async () => {
    await execute('texture.add_from_library', { location });
    await save();
    await execute('document.close', { id: current().id });
    // Another document takes the new file while the tab is closed.
    lib.put(location, NEW);
    await execute('texture.add_from_library', { location });
    await reopenClosed();
    const reopened = current();
    expect(Object.values(reopened.state.textures)[0].data).toBe(ROCK);
    await execute('scene.add_primitive', { type: 'cube' });
    const saved = await save();
    expect(lib.files.get(location)!.data).toBe(NEW);
    expect(saved.library?.written).toEqual([]);
    expect(saved.library?.skipped).toHaveLength(1);
  });

  it('does not write them either when the tab is saved without a change of its own', async () => {
    await execute('texture.add_from_library', { location });
    await save();
    await execute('document.close', { id: current().id });
    lib.put(location, NEW);
    await execute('texture.add_from_library', { location });
    await reopenClosed();
    await save();
    expect(lib.files.get(location)!.data).toBe(NEW);
  });
});
