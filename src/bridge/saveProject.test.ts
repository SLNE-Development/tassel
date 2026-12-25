// Saving through the editor: what counts as saved and which paths are written.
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
    // The time of the file (saving asks for it); not a write.
    if (command === 'project_file_times') return [];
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
