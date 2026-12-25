import { beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, services, useApp } from '../../app/store';
import { createAppState } from '../../core/state';
import type { Services } from '../../core/types';
import { createImagingService } from '../../imaging/service';
import { addLibraryTexture, importIntoLibrary } from './libraryUi';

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
      baseline: () => undefined,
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
