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
});
