import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import { LibraryMemory, type LibraryEntry } from '../../core/textureLibrary';
import type { DocState, Services } from '../../core/types';
import { createImagingService } from '../../imaging/service';
import { addLibraryTexture, importIntoLibrary, linkStatus, takeLibraryVersion, canSaveToLibrary } from './libraryUi';

const project = vi.hoisted(() => ({ id: 'first' }));
vi.mock('../../texlib', () => ({ libraryProject: () => Promise.resolve({ id: project.id }) }));

describe('library actions', () => {
  let png: string;
  const written: (string | undefined)[] = [];

  beforeEach(async () => {
    useApp.setState(createAppState(), true);
    services.imaging = createImagingService();
    png = await services.imaging.blank(16, 16, '#ffffff');
    project.id = 'first';
    written.length = 0;
    services.textureLibrary = {
      config: async () => ({ project: null, config: { textures: { defaultNamespace: null, defaultFolder: 'block' } } }),
      entries: async () => [],
      memory: new LibraryMemory(),
      read: async () => ({ entry: { animation: null }, data: png }),
      write: async (link: object, data: string, opts?: { source?: string }) => {
        written.push(opts?.source);
        return { ...link, location: 'minecraft:block/a', source: opts?.source ?? 'default', sourceKind: 'project', file: '', size: 0, width: 16, height: 16, modified: 0, animation: null, readOnly: false, data };
      },
    } as unknown as Services['textureLibrary'];
  });

  it('adds a library texture to the document that was active when asked, though a command runs before it', async () => {
    const first = useApp.getState().activeDocId;
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const blank = services.imaging!.blank;
    vi.spyOn(services.imaging!, 'blank').mockImplementationOnce((...args) => held.then(() => blank(...args)));
    const long = execute('paint.create_texture', { width: 16, height: 16 });
    const switching = execute('document.new');
    const adding = addLibraryTexture({ location: 'minecraft:block/a', source: '' });
    finish();
    await Promise.all([long, switching, adding]);
    expect(useApp.getState().docs[first].state.textures).toHaveProperty(String(await adding));
  });

  it('keeps importing into the project it started with when the tab changes between files', async () => {
    const files = ['a', 'b'].map((name) => ({
      name,
      data: async () => {
        // The tab changes while the second file is read: the library now belongs to another project.
        if (name === 'b') {
          await execute('document.new');
          project.id = 'second';
        }
        return png;
      },
    }));
    expect(await importIntoLibrary(files, 'minecraft', 'block')).toBe(2);
    expect(written).toEqual([undefined, 'project:first']);
  });
});

describe('differing textures', () => {
  const link = { namespace: 'minecraft', path: 'block/a' };
  const location = 'minecraft:block/a';
  const texture = { id: 't', data: 'old', link };
  const entry = { readOnly: false } as LibraryEntry;
  /** A document that shows `texture` and whose history is `past`. */
  const docOf = (id: string, past: (typeof texture)[] = []) => ({
    id,
    state: { textures: { t: texture } } as unknown as DocState,
    past: past.map((t) => ({ textures: { t } }) as unknown as DocState),
    future: [],
  });

  // The status is computed: the image differs from the file as last read, and a save would not write it over the file.
  it('differs where the file has an image the document does not know, and nowhere else', () => {
    const memory = new LibraryMemory();
    memory.markRead(location, 'new');
    memory.learn('d', location, 'old');
    expect(linkStatus(memory, docOf('d'), texture, entry, true)).toBe('differs');
    // Another document that knows nothing of the file cannot tell that it may write over it either.
    expect(linkStatus(memory, docOf('other'), texture, entry, true)).toBe('differs');
    // The document wrote that image itself: it may write it again.
    memory.wrote('d', location, 'new');
    expect(linkStatus(memory, docOf('d'), texture, entry, true)).toBe('linked');
    // The file as the document shows it, or not read yet: nothing differs.
    expect(linkStatus(memory, docOf('d'), { ...texture, data: 'new' }, entry, true)).toBe('linked');
    expect(linkStatus(new LibraryMemory(), docOf('d'), texture, entry, true)).toBe('linked');
    expect(linkStatus(memory, docOf('d'), texture, null, true)).toBe('missing');
  });

  it('goes back with the history: an image the file had before is what an undo shows', () => {
    const memory = new LibraryMemory();
    memory.learn('d', location, 'base');
    memory.markRead(location, 'base');
    const painted = { ...texture, data: 'painted' };
    expect(linkStatus(memory, docOf('d', [{ ...texture, data: 'base' }]), painted, entry, true)).toBe('linked');
    memory.markRead(location, 'someone else');
    expect(linkStatus(memory, docOf('d', [{ ...texture, data: 'base' }]), painted, entry, true)).toBe('differs');
  });

  it('shows read-only files as vanilla, without offering to save there', () => {
    const memory = new LibraryMemory();
    memory.markRead(location, 'new');
    const vanilla = { readOnly: true } as LibraryEntry;
    expect(linkStatus(memory, docOf('d'), texture, vanilla, true)).toBe('vanilla');
    expect(canSaveToLibrary('differs', vanilla)).toBe(false);
    expect(canSaveToLibrary('differs', entry)).toBe(true);
    expect(canSaveToLibrary('linked', entry)).toBe(true);
  });

  it('takes the library version in that document, even from another tab', async () => {
    useApp.setState(createAppState(), true);
    services.imaging = createImagingService();
    const old = await services.imaging.blank(16, 16, '#000000');
    const data = await services.imaging.blank(16, 16, '#ffffff');
    services.textureLibrary = { memory: new LibraryMemory(), read: async () => ({ entry: { animation: null }, data }) } as unknown as Services['textureLibrary'];
    const { id } = (await execute('texture.add', { name: 'a', mimeType: 'image/png', data: old, width: 16, height: 16 })) as { id: string };
    const first = useApp.getState().activeDocId;
    await execute('document.new', {});
    await takeLibraryVersion(first, { id, link });
    expect(useApp.getState().docs[first].state.textures[id]).toMatchObject({ data, link });
  });
});
