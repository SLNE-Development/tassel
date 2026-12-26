// One tab per file (#149) and saving over a file that changed on disk (#307): the open dialog, files handed over
// by the system, the MCP tool file_open and the save paths of the editor and of AI clients.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, selectActiveDoc, useApp } from '../app/store';
import { createAppState } from '../core/state';

interface Disk {
  text: string;
  time: number | null;
}
const disk = new Map<string, Disk>();
const reads: string[] = [];
const writes: string[] = [];
let clock = 1000;
let picked: string | null = null;
let chosenSavePath: string | null = null;

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { path?: string; paths?: string[]; contents?: string }) => {
    if (command === 'read_text_file') {
      reads.push(args.path!);
      return disk.get(args.path!)?.text ?? '';
    }
    if (command === 'project_file_times') return args.paths!.map((path) => disk.get(path)?.time ?? null);
    if (command === 'write_text_file') {
      writes.push(args.path!);
      disk.set(args.path!, { text: args.contents!, time: ++clock });
    }
    return undefined;
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: async () => picked,
  save: async () => chosenSavePath,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

const { openProject, saveProject } = await import('./files');
const { openFiles } = await import('./startupFiles');
const { agentOpenProject } = await import('./openFile');
const { agentBeforeSave, answerDiskChange, registerDiskDialog, usePendingDiskChange } = await import('./saveGuard');
/** The dialog is mounted. */
let unregister = registerDiskDialog();
const { changedOnDisk } = await import('./fileTimes');

const FILE = 'C:/models/house.tessel';
const docs = () => Object.values(useApp.getState().docs);
const active = () => selectActiveDoc(useApp.getState());

/** The text of a project with one cube, to put on the fake disk. */
async function projectText(): Promise<string> {
  await execute('document.new', {});
  await execute('scene.add_primitive', { type: 'cube' });
  const { id, json } = (await execute('document.serialize', { compact: true })) as { id: string; json: string };
  await execute('document.close', { id });
  return json;
}

beforeEach(async () => {
  useApp.setState(createAppState(), true);
  disk.clear();
  reads.length = 0;
  writes.length = 0;
  picked = null;
  chosenSavePath = null;
  answerDiskChange('cancel');
  disk.set(FILE, { text: await projectText(), time: 500 });
});

describe('opening a file that is open already', () => {
  it('the open dialog shows the tab of the file, however the path is spelled', async () => {
    picked = FILE;
    await openProject();
    const first = active().id;
    await execute('document.new', {});
    expect(docs()).toHaveLength(3);
    picked = 'c:\\Models\\House.tessel';
    await openProject();
    expect(docs()).toHaveLength(3);
    expect(active().id).toBe(first);
    expect(reads).toEqual([FILE]);
  });

  it('files handed over by the system show the open tab too', async () => {
    await openFiles([FILE]);
    const first = active().id;
    await execute('document.new', {});
    await openFiles([FILE]);
    expect(active().id).toBe(first);
    expect(docs().filter((doc) => doc.filePath === FILE)).toHaveLength(1);
  });

  it('file_open reports the tab it showed and loads nothing; a new file is opened', async () => {
    const opened = await agentOpenProject({ json: disk.get(FILE)!.text, path: FILE, name: 'house' });
    expect(opened.activated).toBeUndefined();
    await execute('document.new', {});
    const again = await agentOpenProject({ json: disk.get(FILE)!.text, path: 'C:\\models\\HOUSE.tessel', name: 'house' });
    expect(again).toMatchObject({ id: opened.id, activated: true, active: true });
    expect(active().id).toBe(opened.id);
    expect(docs().filter((doc) => doc.filePath !== null)).toHaveLength(1);

    // activate: false leaves the visible tab alone.
    await execute('document.new', {});
    const visible = active().id;
    const background = await agentOpenProject({ json: disk.get(FILE)!.text, path: FILE, name: 'house', activate: false });
    expect(background).toMatchObject({ id: opened.id, activated: true, active: false });
    expect(active().id).toBe(visible);
  });
});

describe('the other ways to open a project file', () => {
  it('opening by path (drop, model dialog) shows the open tab', async () => {
    const { openModelPaths } = await import('../ui/modelImport/modelImportFlows');
    await openFiles([FILE]);
    const first = active().id;
    await execute('document.new', {});
    await openModelPaths(['c:\\Models\\house.TESSEL']);
    expect(active().id).toBe(first);
    expect(docs().filter((doc) => doc.filePath !== null)).toHaveLength(1);
  });

  it('reopening a closed tab shows the tab of its file if that is open again, else keeps the time the closed tab knew', async () => {
    const { installShellWatch, reopenClosed } = await import('../ui/shellState');
    installShellWatch();
    await openFiles([FILE]);
    const closedId = active().id;
    await execute('document.close', { id: closedId });
    // Somebody changed the file while the tab was closed.
    disk.get(FILE)!.time = 900;
    await reopenClosed();
    const reopened = active();
    expect(reopened.filePath).toBe(FILE);
    // The time is the one from before it was closed: the change is still noticed.
    expect(await changedOnDisk(reopened.id, FILE)).toBe(true);

    await execute('document.new', {});
    await openFiles([FILE]);
    expect(docs().filter((doc) => doc.filePath === FILE)).toHaveLength(1);
  });

  it('reopening a closed tab with edits the open tab lacks brings them back detached from the file', async () => {
    const { installShellWatch, reopenClosed } = await import('../ui/shellState');
    installShellWatch();
    await openFiles([FILE]);
    await execute('scene.add_primitive', { type: 'uv_sphere' });
    const edited = active();
    await execute('document.close', { id: edited.id });
    await openFiles([FILE]);
    const open = active().id;
    await reopenClosed();
    expect(active().id).not.toBe(open);
    expect(active()).toMatchObject({ filePath: null, dirty: true });
    expect(active().state.order).toHaveLength(edited.state.order.length);
    expect(docs().filter((doc) => doc.filePath === FILE)).toHaveLength(1);
  });

  it('file_open says when the tab it shows is older than the file', async () => {
    const text = disk.get(FILE)!.text;
    await agentOpenProject({ json: text, path: FILE, name: 'house' });
    expect((await agentOpenProject({ json: text, path: FILE, name: 'house' })).changedOnDisk).toBeUndefined();
    disk.get(FILE)!.time = 900;
    expect(await agentOpenProject({ json: text, path: FILE, name: 'house' })).toMatchObject({ activated: true, changedOnDisk: true });
  });
});

describe('without a dialog to ask in', () => {
  it('saves a copy under another name instead of waiting forever or overwriting (the crash screen)', async () => {
    picked = FILE;
    await openProject();
    disk.get(FILE)!.time = 900;
    unregister();
    chosenSavePath = null;
    await expect(saveProject()).resolves.toBe(false);
    expect(writes).toEqual([]);
    chosenSavePath = 'C:/models/copy';
    await expect(saveProject()).resolves.toBe(true);
    expect(writes).toEqual(['C:/models/copy.tessel']);
    unregister = registerDiskDialog();
  });

  it('settles a question that is open when the last dialog goes away', async () => {
    picked = FILE;
    await openProject();
    disk.get(FILE)!.time = 900;
    const saving = saveProject();
    await vi.waitFor(() => expect(usePendingDiskChange.getState().name).not.toBeNull());
    unregister();
    await expect(saving).resolves.toBe(false);
    expect(usePendingDiskChange.getState().name).toBeNull();
    expect(writes).toEqual([]);
    unregister = registerDiskDialog();
  });
});

describe('saving over a file that changed on disk', () => {
  async function openIt(): Promise<string> {
    picked = FILE;
    await openProject();
    return active().id;
  }
  const askedName = () => usePendingDiskChange.getState().name;
  const waitForQuestion = () => vi.waitFor(() => expect(askedName()).not.toBeNull());

  it('writes without asking while the file is as the document last saw it', async () => {
    await openIt();
    await expect(saveProject()).resolves.toBe(true);
    expect(writes).toEqual([FILE]);
    expect(askedName()).toBeNull();
  });

  it('asks once when the file changed, and overwrites on request', async () => {
    const id = await openIt();
    disk.get(FILE)!.time = 900;
    const saving = saveProject();
    await waitForQuestion();
    expect(askedName()).toBe('house');
    answerDiskChange('overwrite');
    await expect(saving).resolves.toBe(true);
    expect(writes).toEqual([FILE]);
    // The save is the new state of the file: the next one does not ask again.
    expect(await changedOnDisk(id, FILE)).toBe(false);
    await expect(saveProject()).resolves.toBe(true);
    expect(writes).toEqual([FILE, FILE]);
  });

  it('writes nothing on cancel and asks for another file on save as', async () => {
    await openIt();
    disk.get(FILE)!.time = 900;
    let saving = saveProject();
    await waitForQuestion();
    answerDiskChange('cancel');
    await expect(saving).resolves.toBe(false);
    expect(writes).toEqual([]);

    chosenSavePath = 'C:/models/copy';
    saving = saveProject();
    await waitForQuestion();
    answerDiskChange('saveAs');
    await expect(saving).resolves.toBe(true);
    expect(writes).toEqual(['C:/models/copy.tessel']);
    expect(active().filePath).toBe('C:/models/copy.tessel');
  });

  it('does not count a time that is unknown as a change, before or after', async () => {
    disk.get(FILE)!.time = null;
    const id = await openIt();
    disk.get(FILE)!.time = 900;
    expect(await changedOnDisk(id, FILE)).toBe(false);
    await expect(saveProject()).resolves.toBe(true);
    // Known from the save on; a missing time later (network share not chosen, file gone) is still not a change.
    disk.get(FILE)!.time = null;
    expect(await changedOnDisk(id, FILE)).toBe(false);
  });

  it('is not a content change: no undo step, not unsaved', async () => {
    const id = await openIt();
    const before = useApp.getState().docs[id]!;
    await saveProject();
    const after = useApp.getState().docs[id]!;
    expect(after.dirty).toBe(false);
    expect(after.past).toEqual(before.past);
  });

  it('refuses an AI client unless the file is as the document last saw it', async () => {
    const id = await openIt();
    await expect(agentBeforeSave({ id, path: FILE })).resolves.toEqual({});
    disk.get(FILE)!.time = 900;
    await expect(agentBeforeSave({ id, path: FILE })).rejects.toThrow(/changed on disk.*overwrite: true/);
    // Another file of the document is nothing to refuse.
    await expect(agentBeforeSave({ id, path: 'C:/models/other.tessel' })).resolves.toEqual({});
  });
});
