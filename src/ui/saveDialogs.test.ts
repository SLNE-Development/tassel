// Names from a document never reach a native save dialog as a path: the dialog looks its suggestion up before
// the user confirms anything, which for a network path already contacts the server (#339).
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDocState } from '../core/state';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const dialog = vi.hoisted(() => ({ save: vi.fn(async (_options: { defaultPath?: string }) => null) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: dialog.save, open: vi.fn() }));

let store: typeof import('../app/store');
let items: typeof import('./items/itemActions');
let pixel: typeof import('./pixel/pixelActions');
let projects: typeof import('./projects/projectsStore');

beforeAll(async () => {
  store = await import('../app/store');
  items = await import('./items/itemActions');
  pixel = await import('./pixel/pixelActions');
  projects = await import('./projects/projectsStore');
}, 60_000);

beforeEach(() => {
  dialog.save.mockClear();
  projects.useProjects.setState({ projects: [], activeId: null });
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

  it('does not take an item id as a path', async () => {
    for (const id of [evil, '//evil/share/x']) {
      dialog.save.mockClear();
      setState({ format: 'minecraft_item', item: { version: '1.21.4', namespace: 'minecraft', id, definition: {} } });
      await items.saveItemDefinition(true);
      expect(suggested()).toMatch(/^[^\\/:]+\.json$/);
    }
  });

  it('keeps item names inside the project folder', async () => {
    projects.useProjects.setState({ projects: [{ id: 'p', name: 'P', path: 'C:\\pack', exists: true, isRepo: false, remote: null, branch: null }], activeId: 'p' });
    setState({ format: 'minecraft_item', item: { version: '1.21.4', namespace: String.raw`..\..`, id: String.raw`../..\..\evil`, definition: {} } });
    await items.saveItemDefinition(true);
    expect(suggested().startsWith('C:\\pack\\assets\\')).toBe(true);
    expect(suggested().split('\\')).not.toContain('..');
  });
});
