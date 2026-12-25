// What the editor says after a save that leaves the document unsaved.
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
let duringWrite: () => Promise<unknown> = async () => {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => void (await duringWrite()), isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => 'C:/a/b.tessel', open: vi.fn() }));
const toasts = vi.hoisted(() => ({ notifyInfo: vi.fn(), notifySuccess: vi.fn(), notifyError: vi.fn() }));
vi.mock('./toast', () => toasts);

let store: typeof import('../app/store');
let actions: typeof import('./actions');
let getT: typeof import('../i18n').getT;

beforeAll(async () => {
  store = await import('../app/store');
  actions = await import('./actions');
  ({ getT } = await import('../i18n'));
}, 60_000);

describe('saveActiveDoc', () => {
  it('says that there are still unsaved changes instead of "saved"', async () => {
    duringWrite = () => store.execute('scene.add_primitive', { type: 'cube' });
    await actions.saveActiveDoc();
    expect(toasts.notifyInfo).toHaveBeenCalledWith(getT().toasts.savedStillUnsaved, 'b');
    expect(toasts.notifySuccess).not.toHaveBeenCalled();

    duringWrite = async () => {};
    await actions.saveActiveDoc();
    expect(toasts.notifySuccess).toHaveBeenCalledWith(getT().toasts.saved, 'b');
  });

  it('names the textures that were not written to the library instead of "saved"', async () => {
    const { parseTextureLocation } = await import('../core/textureLibrary');
    toasts.notifyInfo.mockClear();
    toasts.notifySuccess.mockClear();
    store.services.textureLibrary = {
      baseline: () => 'old',
      entries: async () => [],
      isMarkedOutdated: () => false,
      write: async () => {
        throw new Error('read-only');
      },
    } as unknown as NonNullable<typeof store.services.textureLibrary>;
    const texture = { id: 't', name: 'Rock', mimeType: 'image/png', data: 'new', width: 16, height: 16, link: parseTextureLocation('ns:block/rock') };
    store.useApp.setState((app) => {
      const doc = app.docs[app.activeDocId];
      return { docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, textures: { t: texture as never } } } } };
    });
    const notWritten = vi.fn();
    await actions.saveActiveDoc(false, notWritten);
    expect(notWritten).toHaveBeenCalledWith(['Rock']);
    expect(toasts.notifyInfo).toHaveBeenCalledWith(getT().toasts.savedTexturesNotWritten(['Rock']), 'b');
    expect(toasts.notifySuccess).not.toHaveBeenCalled();
    // Saved all the same: a read-only library must not keep the document unsaved for ever.
    expect(store.useApp.getState().docs[store.useApp.getState().activeDocId].dirty).toBe(false);
    store.services.textureLibrary = undefined;
  });
});
