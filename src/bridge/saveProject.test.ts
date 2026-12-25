// Saving through the editor: what counts as saved, which paths are written, and suggested file names.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, useApp } from '../app/store';
import { createAppState } from '../core/state';

const written: { command: string; path: string }[] = [];
const suggested: string[] = [];
let chosen: string | null = null;
let duringWrite: () => Promise<unknown> = async () => {};

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { path: string }) => {
    written.push({ command, path: args.path });
    await duringWrite();
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: async () => null,
  save: async (options: { defaultPath: string }) => {
    suggested.push(options.defaultPath);
    return chosen;
  },
}));

const { saveProject, saveImage } = await import('./files');
const { exportTexture } = await import('../ui/pixel/pixelActions');

const doc = () => selectActiveDoc(useApp.getState());
const cube = () => execute('scene.add_primitive', { type: 'cube' });

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  written.length = 0;
  suggested.length = 0;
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

describe('suggested image names', () => {
  it.each([
    ['image/png', 'block_stone.png'],
    ['image/jpeg', 'block_stone.jpg'],
    ['image/webp', 'block_stone.webp'],
  ] as const)('are the same for %s textures', async (mimeType, name) => {
    const { id } = (await execute('texture.add', { name: 'block/stone', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', width: 1, height: 1 })) as { id: string };
    useApp.setState((app) => {
      const d = app.docs[app.activeDocId];
      const textures = { ...d.state.textures, [id]: { ...d.state.textures[id], mimeType } };
      return { ...app, docs: { ...app.docs, [d.id]: { ...d, state: { ...d.state, textures } } } };
    });
    await exportTexture(id);
    expect(suggested).toEqual([name]);
  });

  it('replaces characters a file name cannot have', async () => {
    await saveImage({ mimeType: 'image/png', base64: '' }, 'a/b');
    expect(suggested).toEqual(['a_b.png']);
  });
});
