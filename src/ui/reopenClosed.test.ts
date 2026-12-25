// Ctrl+Shift+T: the reopened tab only counts as saved if it was saved and its file still has its content.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, useApp } from '../app/store';
import { serializeProject } from '../core/project';
import { activeDoc, createAppState } from '../core/state';

const disk = new Map<string, string>();
const times = new Map<string, number>();
const reads: string[] = [];
/** While set, reading a file waits for it: `read` says that a read has begun. */
let gate: { read: () => void; released: Promise<void> } | null = null;

function holdReads() {
  let release = () => {};
  let read = () => {};
  const reading = new Promise<void>((resolve) => (read = resolve));
  gate = { read: () => read(), released: new Promise<void>((resolve) => (release = resolve)) };
  return { reading, release: () => release() };
}

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { path?: string; paths?: string[] }) => {
    if (command === 'project_file_times') return args.paths!.map((path) => times.get(path) ?? null);
    // Only the guarded command: the path of a document can come from an MCP client or a file.
    if (command !== 'read_linked_text_file') throw new Error(`unexpected ${command}`);
    reads.push(args.path!);
    gate?.read();
    await gate?.released;
    const text = disk.get(args.path!);
    if (text === undefined) throw new Error(`cannot read ${args.path}`);
    return text;
  },
}));

const { installShellWatch, reopenClosed } = await import('./shellState');
const { rememberFileTime } = await import('../bridge/fileTimes');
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

beforeEach(() => {
  disk.clear();
  times.clear();
  reads.length = 0;
  gate = null;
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
    await addCube();
    expect(current()).toMatchObject({ filePath: null });
    useApp.setState((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], dirty: false } } }), true);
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

  it('is saved without reading the file if its time is what the closed tab knew', async () => {
    await addCube();
    await save();
    times.set(PATH, 7);
    rememberFileTime(current().id, PATH, 7);
    // Not even readable: the unchanged time is enough.
    disk.clear();
    await closeAndReopen();
    expect(current()).toMatchObject({ dirty: false, filePath: PATH });
    expect(reads).toEqual([]);
  });

  it('has its content compared if the file time changed or is not known', async () => {
    await addCube();
    await save();
    rememberFileTime(current().id, PATH, 7);
    times.set(PATH, 8);
    await closeAndReopen();
    // Changed time, same content: still saved, but only after reading it.
    expect(current().dirty).toBe(false);
    expect(reads).toEqual([PATH]);
    rememberFileTime(current().id, PATH, null);
    await closeAndReopen();
    expect(current().dirty).toBe(false);
    expect(reads).toEqual([PATH, PATH]);
  });

  it('is unsaved if its time is what it was but it was edited', async () => {
    await addCube();
    await save();
    await addCube();
    times.set(PATH, 7);
    rememberFileTime(current().id, PATH, 7);
    await closeAndReopen();
    expect(current().dirty).toBe(true);
  });

  it('is unsaved if it was detached from its file, whatever it knew as saved', async () => {
    await addCube();
    await save();
    expect(current().savedState).toBeDefined();
    // As projectsStore detaches a document whose file another one took over; also without the unsaved mark.
    for (const dirty of [true, false]) {
      useApp.setState((app) => ({ ...app, docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], filePath: null, dirty } } }), true);
      await closeAndReopen();
      expect(current()).toMatchObject({ dirty: true, filePath: null });
      expect(current().savedState).toBeUndefined();
    }
  });

  it('appears at once and counts as unsaved until its file has been read', async () => {
    await addCube();
    await save();
    await execute('document.close', { id: current().id });
    const file = holdReads();
    const reopened = reopenClosed();
    await file.reading;
    expect(current()).toMatchObject({ dirty: true, filePath: PATH });
    file.release();
    await reopened;
    expect(current().dirty).toBe(false);
  });

  it('stays unsaved if it was edited while its file was read', async () => {
    await addCube();
    await save();
    await execute('document.close', { id: current().id });
    const file = holdReads();
    const reopened = reopenClosed();
    await file.reading;
    await addCube();
    file.release();
    await reopened;
    expect(current().dirty).toBe(true);
    expect(current().savedState).toBeUndefined();
  });

  it('keeps the order of two quick presses', async () => {
    await execute('document.new', { name: 'First' });
    await addCube();
    await save();
    const first = current().id;
    await execute('document.new', { name: 'Second' });
    await addCube();
    const second = current().id;
    await execute('document.close', { id: first });
    await execute('document.close', { id: second });
    const before = useApp.getState().docOrder.length;
    await Promise.all([reopenClosed(), reopenClosed()]);
    const names = useApp.getState().docOrder.slice(before).map((id) => useApp.getState().docs[id].name);
    expect(names).toEqual(['Second', 'First']);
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
