import { beforeEach, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

let store: typeof import('../app/store');
let local: typeof import('../app/localSettings');
let pending: typeof import('./confirmPending');
let deleteObjects: typeof import('./deleteObjects').deleteObjects;

beforeEach(async () => {
  store = await import('../app/store');
  local = await import('../app/localSettings');
  pending = await import('./confirmPending');
  ({ deleteObjects } = await import('./deleteObjects'));
  await store.execute('document.new', {});
  await store.execute('scene.add_primitive', { type: 'cube' });
  local.resetLocal();
  pending.cancelPending();
});

const count = () => Object.keys(store.selectActiveDoc(store.useApp.getState()).state.objects).length;

describe('deleting objects from the UI', () => {
  it('deletes at once while the setting is off', async () => {
    expect(count()).toBe(1);
    await deleteObjects();
    expect(count()).toBe(0);
    expect(pending.usePendingConfirm.getState().pending).toBeNull();
  });

  it('asks first when the setting is on, and deletes only after the yes', async () => {
    local.setLocal({ confirmDelete: true });
    expect(deleteObjects()).toBeUndefined();
    expect(count()).toBe(1);
    const request = pending.usePendingConfirm.getState().pending!;
    expect(request.title).toContain('Objekt');
    await pending.confirmPending();
    await vi.waitFor(() => expect(count()).toBe(0));
  });

  it('asks about the objects given and says how many', async () => {
    local.setLocal({ confirmDelete: true });
    deleteObjects(['a', 'b', 'c']);
    expect(pending.usePendingConfirm.getState().pending!.title).toContain('3');
  });

  it('does not ask when the command runs without the UI', async () => {
    local.setLocal({ confirmDelete: true });
    await store.execute('scene.delete_objects', {});
    expect(count()).toBe(0);
    expect(pending.usePendingConfirm.getState().pending).toBeNull();
  });
});
