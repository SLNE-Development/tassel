// Paths stored in documents must be read with `read_linked_text_file`, which refuses network paths (#339).
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const backend = vi.hoisted(() => ({ invoke: vi.fn(async (_command: string, _args: unknown) => '{}'), open: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: backend.invoke, isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: backend.open }));

let assets: typeof import('./assets');
let sets: typeof import('./sets');
let library: typeof import('../core/sets/library');

beforeAll(async () => {
  assets = await import('./assets');
  sets = await import('./sets');
  library = await import('../core/sets/library');
  sets.installSets();
}, 60_000);

const lastCall = () => backend.invoke.mock.calls.at(-1);

describe('reading files a document points to', () => {
  it('reads linked assets as linked files', async () => {
    await assets.createAssetFileService()!.read('/a/chair.tessel');
    expect(lastCall()).toEqual(['read_linked_text_file', { path: '/a/chair.tessel' }]);
  });

  it('reads included sets as linked files', async () => {
    await library.setLibrary.reader!('/a/room.tessel');
    expect(lastCall()).toEqual(['read_linked_text_file', { path: '/a/room.tessel' }]);
  });

  it('reads a GeoJSON file the user picked as before', async () => {
    backend.open.mockResolvedValueOnce('/a/nrw.geojson');
    const path = await sets.pickGeoJsonFile();
    await library.setLibrary.reader!(path!);
    expect(lastCall()).toEqual(['read_text_file', { path: '/a/nrw.geojson' }]);
  });
});
