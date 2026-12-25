// Names from a document never reach a native save dialog as a path: the dialog looks its suggestion up before
// the user confirms anything, which for a network path already contacts the server (#339).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDocState } from '../core/state';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const dialog = vi.hoisted(() => ({ save: vi.fn(async (_options: { defaultPath?: string }) => null) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: dialog.save, open: vi.fn() }));

let store: typeof import('../app/store');
let pixel: typeof import('./pixel/pixelActions');

beforeAll(async () => {
  store = await import('../app/store');
  pixel = await import('./pixel/pixelActions');
}, 60_000);

beforeEach(() => {
  dialog.save.mockClear();
});

const evil = String.raw`\\evil\share\x`;

function setState(patch: object): void {
  store.useApp.setState((app) => {
    const doc = app.docs[app.activeDocId];
    return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, filePath: null, state: { ...emptyDocState, ...patch } } } } as never;
  });
}

const suggested = () => dialog.save.mock.calls[0][0].defaultPath!;

describe('save dialog suggestions', () => {
  it('does not take a texture name as a path', async () => {
    for (const name of [evil, '//evil/share/x']) {
      dialog.save.mockClear();
      setState({ textures: { t: { id: 't', name, mimeType: 'image/png', data: '', width: 1, height: 1 } } });
      await pixel.exportTexture('t');
      expect(suggested()).toMatch(/^[^\\/:]+\.png$/);
    }
  });
});
