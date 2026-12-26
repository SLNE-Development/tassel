import { beforeEach, describe, expect, it, vi } from 'vitest';

const files = vi.hoisted(() => new Map<string, string>());
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    switch (cmd) {
      case 'project_list':
        return [{ id: 'p', name: 'P', path: 'C:/p', exists: true, remote: null, isRepo: false, branch: null }];
      case 'texlib_folders':
        return [];
      case 'texlib_scan':
        return { assets: 'assets', textures: [...files.keys()].map((file) => ({ file, namespace: 'ns', path: file.slice('assets/ns/textures/'.length, -4), size: 1, modified: 1, width: 16, height: 16 })), truncated: false };
      case 'texlib_read':
        return files.get(String(args.file));
      case 'texlib_write':
        files.set(String(args.file), String(args.base64));
        return 2;
      case 'project_read_text':
        throw new Error('not found');
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  },
}));

/** A PNG header of 16x16; `tag` makes images differ. */
function png(tag: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 16);
  new DataView(bytes.buffer).setUint32(20, 16);
  bytes[29] = tag;
  return Buffer.from(bytes).toString('base64');
}
const ROCK = png(1);
const ROCK_V2 = png(2);
const FILE = 'assets/ns/textures/block/rock.png';
const layers = [{ id: 'a', name: 'Paint', visible: true, opacity: 1, blend: 'normal' as const, data: ROCK }];

beforeEach(() => {
  vi.resetModules();
  files.clear();
  files.set(FILE, ROCK);
});

/** A document with a layered linked texture; `notified` tells which toasts the notices of a refresh raise. */
async function load() {
  const { useProjects } = await import('../ui/projects/projectsStore');
  useProjects.setState({ projects: [{ id: 'p', name: 'P', path: 'C:/p', exists: true, remote: null, isRepo: false, branch: null }], activeId: 'p' });
  const { execute, services, useApp } = await import('../app/store');
  const { textureLibrary } = await import('./service');
  const { notifySync } = await import('./watch');
  const { toastManager } = await import('../ui/toast');
  services.textureLibrary = textureLibrary;
  /** Runs a refresh and returns the toasts its notices raised. */
  const notified = async (): Promise<{ id: string; timeout: number }[]> => {
    const toasts: { id: string; timeout: number }[] = [];
    const stop = toastManager[' subscribe']((event) => toasts.push(event.options as { id: string; timeout: number }));
    notifySync((await execute('library.refresh', {})) as Parameters<typeof notifySync>[0]);
    stop();
    return toasts;
  };
  await execute('document.new', { format: 'minecraft_java' });
  const { id } = (await execute('texture.add_from_library', { location: 'ns:block/rock' })) as { id: string };
  const docId = useApp.getState().activeDocId;
  const patch = () =>
    useApp.setState((app) => {
      const doc = app.docs[docId];
      return { docs: { ...app.docs, [docId]: { ...doc, state: { ...doc.state, textures: { ...doc.state.textures, [id]: { ...doc.state.textures[id], layers } } } } } };
    });
  patch();
  /** Behind everything queued, the notifier's check included. */
  const settled = async () => {
    await new Promise((done) => setTimeout(done));
    await execute('document.list');
  };
  return { execute, notified, settled, id, docId, useApp, textureLibrary };
}

describe('syncing a newly opened document', () => {
  it('queues its refresh at once, ahead of what is asked for next, even while another refresh runs', async () => {
    const { execute, settled, id, docId, useApp } = await load();
    const { setJobWrapper } = await import('../app/store');
    const { startLibraryWatch } = await import('./watch');
    vi.stubGlobal('window', { addEventListener: () => {}, setInterval: () => 0 });
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    let hold = true;
    setJobWrapper((command, params, _options, run) => {
      started.push(command === 'library.refresh' ? `refresh ${(params as { documentIds: string[] }).documentIds[0]}` : command);
      if (!hold) return null;
      hold = false;
      return gate.then(run);
    });
    startLibraryWatch(); // refreshes the open document, and is held there
    const doc = useApp.getState().docs[docId];
    useApp.setState((app) => ({ docs: { ...app.docs, opened: { ...doc, id: 'opened', state: { ...doc.state, textures: { [id]: doc.state.textures[id] } }, past: [], future: [] } } }));
    await Promise.resolve();
    const next = execute('document.list');
    release();
    await next;
    await settled();
    setJobWrapper(null);
    vi.unstubAllGlobals();
    expect(started.slice(0, 3)).toEqual([`refresh ${docId}`, 'refresh opened', 'document.list']);
  });
});

describe('telling about kept textures', () => {
  it('tells once, not again on a later refresh', async () => {
    const { notified, textureLibrary } = await load();
    files.set(FILE, ROCK_V2);
    expect(await notified()).toEqual([expect.objectContaining({ timeout: 0 })]);
    expect(await notified()).toEqual([]);
    expect(textureLibrary.memory.latest('ns:block/rock')).toBe(ROCK_V2);
    // The file changes again: a new content, a new notice.
    files.set(FILE, png(3));
    expect(await notified()).toHaveLength(1);
  });

  it('says nothing when the same command gives the texture the new image', async () => {
    const { execute, notified, id, docId, useApp } = await load();
    await execute('library.import', { name: 'rock', namespace: 'ns', folder: 'block', data: ROCK_V2, overwrite: true, link: id });
    expect(useApp.getState().docs[docId].state.textures[id].data).toBe(ROCK_V2);
    expect(await notified()).toEqual([]);
  });

  it('tells after an import over the file from anywhere else', async () => {
    const { execute, notified } = await load();
    await execute('library.import', { name: 'rock', namespace: 'ns', folder: 'block', data: ROCK_V2, overwrite: true });
    expect(await notified()).toHaveLength(1);
  });
});
