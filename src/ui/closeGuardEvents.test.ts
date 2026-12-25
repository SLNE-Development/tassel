import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDom } from './testDom';

const mocks = vi.hoisted(() => ({ destroy: vi.fn(async () => {}), onClose: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: mocks.destroy, onCloseRequested: mocks.onClose }) }));

const listeners = new Map<string, (event: unknown) => void>();
const reload = vi.fn();
installDom({ location: { reload }, addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) });

let guard: typeof import('./closeGuard');
let jobs: typeof import('../app/jobs');
let store: typeof import('../app/store');

beforeAll(async () => {
  guard = await import('./closeGuard');
  jobs = await import('../app/jobs');
  store = await import('../app/store');
  guard.installCloseGuard();
}, 120_000);
beforeEach(() => jobs.useJobs.setState({ jobs: [] }));

/** Whether the page would ask before it goes away. */
function unloadBlocked(): boolean {
  const event = { preventDefault: vi.fn(), returnValue: undefined as string | undefined };
  listeners.get('beforeunload')!(event);
  return event.preventDefault.mock.calls.length > 0;
}

describe('the desktop close guard', () => {
  it('also registers beforeunload, against a reload that gets through', () => {
    expect(unloadBlocked()).toBe(false);
    store.useApp.setState((app) => ({ docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], dirty: true } } }));
    expect(unloadBlocked()).toBe(true);
    store.useApp.setState((app) => ({ docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], dirty: false } } }));
    jobs.startJob({ kind: 'render', title: 'Video', total: null });
    expect(unloadBlocked()).toBe(true);
  });

  it('does not block quitting, and guards again when the window could not be destroyed', async () => {
    jobs.startJob({ kind: 'render', title: 'Video', total: null });
    guard.quitNow();
    expect(unloadBlocked()).toBe(false);
    mocks.destroy.mockRejectedValueOnce(new Error('no'));
    guard.quitNow();
    await vi.waitFor(() => expect(unloadBlocked()).toBe(true));
  });

  it('does not block a reload the user confirmed', () => {
    jobs.startJob({ kind: 'render', title: 'Video', total: null });
    guard.reloadNow();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(unloadBlocked()).toBe(false);
  });
});
