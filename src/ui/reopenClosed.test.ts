// Ctrl+Shift+T: the reopened tab only counts as saved if it was saved and its file still has its content.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { serializeProject } from '../core/project';
import { activeDoc, createAppState } from '../core/state';

const disk = new Map<string, string>();

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, { path }: { path: string }) => {
    const text = disk.get(path);
    // Only the guarded command: the path of a document can come from an MCP client or a file.
    if (command !== 'read_linked_text_file' || text === undefined) throw new Error(`cannot read ${path}`);
    return text;
  },
}));

const { installShellWatch, reopenClosed } = await import('./shellState');
installShellWatch();

const PATH = 'C:/a.tessel';
const current = () => activeDoc(useApp.getState());
const addCube = () => execute('scene.add_primitive', { type: 'cube' });

async function save() {
  const { id, json, revision } = (await execute('document.serialize', { compact: true })) as { id: string; json: string; revision: string };
  disk.set(PATH, json);
  await execute('document.mark_saved', { id, filePath: PATH, revision });
}

async function closeAndReopen() {
  await execute('document.close', { id: current().id });
  await reopenClosed();
}

beforeEach(async () => {
  disk.clear();
  useApp.setState(createAppState(), true);
});

describe('a reopened tab', () => {
  it('still has unsaved changes if they were discarded', async () => {
    await addCube();
    await save();
    await addCube();
    await closeAndReopen();
    expect(current()).toMatchObject({ dirty: true, filePath: PATH });
    expect(current().state.order).toHaveLength(2);
    expect(current().savedState).toBeUndefined();
  });

  it('is unsaved if it never had a file', async () => {
    await execute('document.load', { json: serializeProject({ ...current(), name: 'Imported' }) });
    await addCube();
    await useApp.setState((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], dirty: false } } }), true);
    await closeAndReopen();
    expect(current()).toMatchObject({ dirty: true, filePath: null });
  });

  it('is saved if it was and the file still has its content', async () => {
    await addCube();
    await save();
    await closeAndReopen();
    expect(current()).toMatchObject({ dirty: false, filePath: PATH });
    expect(current().savedState).toBe(current().state);
  });

  it('is unsaved if the file changed meanwhile', async () => {
    await addCube();
    await save();
    await execute('document.close', { id: current().id });
    disk.set(PATH, serializeProject(current()));
    await reopenClosed();
    expect(current()).toMatchObject({ dirty: true, filePath: PATH });
  });

  it('is unsaved if the file is gone', async () => {
    await addCube();
    await save();
    disk.clear();
    await closeAndReopen();
    expect(current()).toMatchObject({ dirty: true, filePath: PATH });
  });

  it('works for a Minecraft document', async () => {
    await execute('document.new', { name: 'Block', format: 'minecraft_java' });
    await execute('cuboid.add', {});
    await save();
    await closeAndReopen();
    expect(current().dirty).toBe(false);
    await execute('cuboid.add', {});
    await closeAndReopen();
    expect(current().dirty).toBe(true);
  });
});
