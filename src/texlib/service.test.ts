import { beforeEach, describe, expect, it, vi } from 'vitest';

const backend = vi.hoisted(() => ({ invoke: null as unknown as (cmd: string, args: Record<string, unknown>) => unknown }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => backend.invoke(cmd, args),
  isTauri: () => false,
}));

const project = { id: 'p', name: 'P', path: 'C:/p', exists: true, remote: null, isRepo: false, branch: null };
const scanned = (path: string) => ({ file: `assets/ns/textures/${path}.png`, namespace: 'ns', path, size: 1, modified: 1, width: 16, height: 16 });

/** A backend whose folder list and scans can be held back, and a project with files. */
class Backend {
  folders: { source: string; id: string; name: string; path: string; exists: boolean }[] = [];
  textures = [scanned('block/rock')];
  files = new Map<string, string>();
  scans = 0;
  hold = false;
  private held: (() => void)[] = [];

  release() {
    this.hold = false;
    for (const go of this.held.splice(0)) go();
  }

  private direct(dir: string) {
    const prefix = dir ? `${dir}/` : '';
    const entries = new Map<string, { name: string; path: string; kind: 'dir' | 'file' }>();
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      entries.set(name, { name, path: prefix + name, kind: rest.length ? 'dir' : 'file' });
    }
    return [...entries.values()];
  }

  async invoke(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    switch (cmd) {
      case 'project_list':
        return [project];
      case 'texlib_folders':
        return [...this.folders];
      case 'texlib_add_folder': {
        const folder = { source: 'folder:f', id: 'f', name: 'F', path: String(args.path), exists: true };
        this.folders.push(folder);
        return folder;
      }
      case 'texlib_scan': {
        this.scans++;
        if (this.hold) await new Promise<void>((go) => this.held.push(go));
        return { assets: 'assets', textures: args.source === 'project:p' ? this.textures : [], truncated: false };
      }
      case 'texlib_move':
        this.textures = [scanned('block/stone')];
        return undefined;
      case 'texlib_list_files': {
        const prefix = args.dir ? `${args.dir}/` : '';
        const all = [...this.files.keys()].filter((p) => p.startsWith(prefix)).sort();
        return all.slice(0, 5000).map((path) => ({ name: path.split('/').pop()!, path, kind: 'file' }));
      }
      case 'project_list_dir':
        return this.direct(String(args.dir));
      case 'project_read_text': {
        const text = this.files.get(String(args.path));
        if (text === undefined) throw new Error('not found');
        return text;
      }
      case 'project_write_text':
        this.files.set(String(args.path), String(args.contents));
        return args.path;
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  }
}

let fake: Backend;

beforeEach(() => {
  vi.resetModules();
  fake = new Backend();
  backend.invoke = (cmd, args) => fake.invoke(cmd, args);
});

async function load() {
  const { useProjects } = await import('../ui/projects/projectsStore');
  useProjects.setState({ projects: [project], activeId: 'p' });
  return import('./service');
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe('library scans', () => {
  it('finds a folder added while a scan is running', async () => {
    const { textureLibrary } = await load();
    fake.hold = true;
    const first = textureLibrary.entries();
    await settle();
    const added = textureLibrary.addFolder('C:/extra');
    await settle();
    fake.release();
    await expect(added).resolves.toMatchObject({ id: 'folder:f' });
    await first;
  });

  it('shares one follow-up scan between refreshes requested during a scan', async () => {
    const { textureLibrary } = await load();
    fake.hold = true;
    const first = textureLibrary.entries();
    await settle();
    fake.textures = [scanned('block/rock'), scanned('block/new')];
    const refreshes = [1, 2, 3].map(() => textureLibrary.entries({ refresh: true }));
    await settle();
    fake.release();
    for (const entries of await Promise.all(refreshes)) expect(entries).toHaveLength(2);
    await first;
    expect(fake.scans).toBe(2);
  });

  it('is not wedged by a failing scan', async () => {
    const { textureLibrary, onLibraryChange } = await load();
    const off = onLibraryChange(() => {
      throw new Error('boom');
    });
    fake.hold = true;
    const first = textureLibrary.entries();
    const failed = expect(first).rejects.toThrow('boom');
    await settle();
    const second = textureLibrary.entries({ refresh: true });
    const secondFailed = expect(second).rejects.toThrow('boom');
    fake.release();
    await failed;
    await secondFailed;
    off();
    await expect(textureLibrary.entries({ refresh: true })).resolves.toHaveLength(1);
  });
});

describe('moving a texture in a large project', () => {
  const model = JSON.stringify({ textures: { all: 'ns:block/rock' } });

  async function move(paths: string[]) {
    for (const path of paths) fake.files.set(path, model);
    const { textureLibrary } = await load();
    return textureLibrary.move({ namespace: 'ns', path: 'block/rock' }, { namespace: 'ns', path: 'block/stone' });
  }

  it.each([
    ['spread over nested folders', (i: number) => `assets/ns/models/d${i % 3}/e${i % 7}/m${i}.json`],
    ['directly in one folder', (i: number) => `assets/ns/models/block/m${i}.json`],
  ])('rewrites every model %s', async (_, path) => {
    const paths = Array.from({ length: 5600 }, (_, i) => path(i));
    const { rewritten } = await move(paths);
    expect(rewritten).toHaveLength(paths.length);
    expect(new Set(rewritten).size).toBe(paths.length);
    expect(paths.every((p) => fake.files.get(p)!.includes('ns:block/stone'))).toBe(true);
  });

  it('carries what the documents know of the file to its new location', async () => {
    const { textureLibrary } = await load();
    textureLibrary.memory.learn('d', 'ns:block/rock', 'old');
    textureLibrary.memory.wrote('d', 'ns:block/rock', 'mine');
    await textureLibrary.move({ namespace: 'ns', path: 'block/rock' }, { namespace: 'ns', path: 'block/stone' });
    expect(textureLibrary.memory.knows('d', 'ns:block/stone', 'old')).toBe(true);
    expect(textureLibrary.memory.written('d', 'ns:block/stone')).toBe('mine');
  });
});

describe('vanilla textures', () => {
  it('reads the real animation of an animated texture', async () => {
    const png = new Uint8Array(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(png.buffer).setUint32(16, 16);
    new DataView(png.buffer).setUint32(20, 64);
    const mcmeta = new TextEncoder().encode('{"animation":{"frametime":2}}');
    const files = new Map([
      ['assets/minecraft/textures/block/water.png', png],
      ['assets/minecraft/textures/block/water.png.mcmeta', mcmeta],
    ]);
    vi.doMock('../mcassets', async () => {
      const { MinecraftAssets } = await import('../mcassets/loader');
      const assets = new MinecraftAssets({ read: async (p) => files.get(p) ?? null, list: async () => [...files.keys()] });
      return {
        getMinecraftAssets: () => assets,
        minecraftAssetsStatus: () => ({ state: 'ready', path: 'x', info: null, error: null }),
        onMinecraftAssetsChange: () => () => {},
      };
    });
    const { textureLibrary } = await load();
    const file = await textureLibrary.read({ namespace: 'minecraft', path: 'block/water' });
    expect(file!.entry.animation).toEqual({ frames: 4, frametime: 2, interpolate: false, frameWidth: 16, frameHeight: 16 });
    vi.doUnmock('../mcassets');
  });
});

describe('what the documents know of the files', () => {
  it('keeps it per document and location and tells the listeners of changes', async () => {
    const { textureLibrary, onLibraryChange } = await load();
    let changes = 0;
    onLibraryChange(() => changes++);
    textureLibrary.memory.learn('d', 'ns:block/rock', 'old');
    expect(textureLibrary.memory.knows('d', 'ns:block/rock', 'old')).toBe(true);
    expect(textureLibrary.memory.knows('other', 'ns:block/rock', 'old')).toBe(false);
    expect(changes).toBe(1);
    // A moved file keeps what the documents knew of it.
    textureLibrary.memory.move('ns:block/rock', 'ns:block/stone');
    expect(textureLibrary.memory.knows('d', 'ns:block/stone', 'old')).toBe(true);
  });
});
