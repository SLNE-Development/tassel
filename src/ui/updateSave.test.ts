// "Save and restart" and the notices for documents that stay unsaved after saving.
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
let duringWrite: () => Promise<unknown> = async () => {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => void (await duringWrite()), isTauri: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: async () => 'C:/a/b.tessel', open: vi.fn() }));
const toasts = vi.hoisted(() => ({ notifyInfo: vi.fn(), notifySuccess: vi.fn(), notifyError: vi.fn() }));
vi.mock('./toast', () => toasts);

let store: typeof import('../app/store');
let dialog: typeof import('./UpdateDialog');
let getT: typeof import('../i18n').getT;

beforeAll(async () => {
  store = await import('../app/store');
  dialog = await import('./UpdateDialog');
  ({ getT } = await import('../i18n'));
}, 60_000);

describe('save and restart', () => {
  it('does not restart if a document it did not just save has unsaved changes', async () => {
    const { execute, useApp } = store;
    const clean = useApp.getState().activeDocId;
    await execute('document.new', {});
    await execute('scene.add_primitive', { type: 'cube' });
    duringWrite = () => execute('scene.add_primitive', { type: 'cube' }, { documentId: clean });
    await expect(dialog.saveAll()).resolves.toBe(false);
    expect(toasts.notifySuccess).toHaveBeenCalledTimes(1);
    expect(toasts.notifyInfo).toHaveBeenCalledWith(getT().updates.notRestarted, expect.any(String));

    // The next try saves it too; a change while it is written is said at once.
    duringWrite = () => execute('scene.add_primitive', { type: 'cube' });
    toasts.notifyInfo.mockClear();
    await expect(dialog.saveAll()).resolves.toBe(false);
    expect(toasts.notifyInfo).toHaveBeenCalledWith(getT().toasts.savedStillUnsaved, expect.any(String));

    duringWrite = async () => {};
    await expect(dialog.saveAll()).resolves.toBe(true);
  });
});
