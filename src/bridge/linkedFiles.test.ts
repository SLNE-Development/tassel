// Paths stored in documents must be read with `read_linked_text_file`, which refuses network paths (#339).
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const backend = vi.hoisted(() => ({ invoke: vi.fn(async (_command: string, _args: unknown) => '{}') }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: backend.invoke, isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn() }));

let assets: typeof import('./assets');

beforeAll(async () => {
  assets = await import('./assets');
}, 60_000);

const lastCall = () => backend.invoke.mock.calls.at(-1);

describe('reading files a document points to', () => {
  it('reads linked assets as linked files', async () => {
    await assets.createAssetFileService()!.read('/a/chair.tessel');
    expect(lastCall()).toEqual(['read_linked_text_file', { path: '/a/chair.tessel' }]);
  });
});
