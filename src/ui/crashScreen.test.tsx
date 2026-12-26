import { act } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, installDom, fire } from './testDom';

const mocks = vi.hoisted(() => ({ destroy: vi.fn(async () => {}), saveAll: vi.fn(async () => ({ status: 'saved' })) }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ destroy: mocks.destroy }) }));
vi.mock('./saveAll', async (actual) => ({ ...(await actual<typeof import('./saveAll')>()), saveAllDocuments: mocks.saveAll }));
vi.mock('./actions', () => ({ saveActiveDoc: vi.fn() }));

const reload = vi.fn();
const dom = installDom({ location: { reload } });

let modules: {
  createRoot: typeof import('react-dom/client').createRoot;
  fallbacks: typeof import('./ErrorFallbacks');
  store: typeof import('../app/store');
  state: typeof import('../core/state');
  guard: typeof import('./closeGuard');
  t: ReturnType<typeof import('../i18n').getT>;
  documentName: typeof import('../i18n').documentName;
  jobs: typeof import('../app/jobs');
};

beforeAll(async () => {
  modules = {
    createRoot: (await import('react-dom/client')).createRoot,
    fallbacks: await import('./ErrorFallbacks'),
    store: await import('../app/store'),
    state: await import('../core/state'),
    guard: await import('./closeGuard'),
    t: (await import('../i18n')).getT(),
    documentName: (await import('../i18n')).documentName,
    jobs: await import('../app/jobs'),
  };
  vi.spyOn(console, 'error').mockImplementation(() => {});
}, 120_000);
afterAll(() => vi.restoreAllMocks());

beforeEach(() => {
  modules.store.useApp.setState(modules.state.createAppState(), true);
  modules.guard.setAppCrashed(false);
  modules.jobs.useJobs.setState({ jobs: [] });
  reload.mockClear();
  mocks.destroy.mockClear();
});

function Boom(): never {
  throw new Error('boom');
}

const markDirty = () =>
  modules.store.useApp.setState((app) => ({ docs: { ...app.docs, [app.activeDocId]: { ...app.docs[app.activeDocId], dirty: true } } }));

async function crash() {
  const { AppErrorBoundary } = modules.fallbacks;
  const container = dom.container();
  const root = modules.createRoot(container as unknown as Element);
  await act(async () =>
    root.render(
      <AppErrorBoundary>
        <Boom />
      </AppErrorBoundary>,
    ),
  );
  return { container, root };
}

describe('the crash screen', () => {
  it('lists a document that becomes unsaved while it is shown', async () => {
    const { container } = await crash();
    const app = () => modules.store.useApp.getState();
    const listed = modules.t.crash.unsavedDocuments([modules.documentName(app().docs[app().activeDocId])]);
    expect(container.textContent).not.toContain(listed);
    await act(async () => markDirty());
    expect(container.textContent).toContain(listed);
  });

  it('reloads at once when nothing is unsaved', async () => {
    const { container } = await crash();
    await act(async () => fire(button(container, modules.t.crash.reload), 'onClick'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(['reload', 'quit'] as const)('asks before %s when a document became unsaved after it rendered', async (kind) => {
    const { t } = modules;
    const { container } = await crash();
    const leave = kind === 'reload' ? reload : mocks.destroy;
    const label = kind === 'reload' ? t.crash.reload : t.crash.quitWithoutSaving;
    // Without act: the screen has not rendered again when the button is pressed. Until then nothing is unsaved.
    const trigger = button(container, kind === 'reload' ? t.crash.reload : t.dialogs.quit);
    markDirty();
    await act(async () => fire(trigger, 'onClick'));
    expect(leave).not.toHaveBeenCalled();
    expect(container.textContent).toContain(kind === 'reload' ? t.crash.reloadConfirm : t.crash.quitConfirm);
    await act(async () => fire(button(container, t.crash.reloadCancel), 'onClick'));
    expect(container.textContent).not.toContain(t.crash.reloadCancel);
    expect(leave).not.toHaveBeenCalled();
    await act(async () => fire(button(container, label), 'onClick'));
    // The confirming button is the first one with that text.
    await act(async () => fire(button(container, label), 'onClick'));
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it.each(['reload', 'quit'] as const)('asks before %s while a job runs, although everything is saved, and names it', async (kind) => {
    const { t, jobs } = modules;
    const { container } = await crash();
    const leave = kind === 'reload' ? reload : mocks.destroy;
    const label = kind === 'reload' ? t.crash.reload : t.dialogs.quitAnyway;
    await act(async () => void jobs.startJob({ kind: 'render', title: 'Turntable video', total: null }));
    expect(container.textContent).toContain('Turntable video');
    await act(async () => fire(button(container, label), 'onClick'));
    expect(leave).not.toHaveBeenCalled();
    expect(container.textContent).toContain(kind === 'reload' ? t.crash.busyReloadConfirm : t.crash.busyQuitConfirm);
    // The user can always leave: the confirming button is the first one with that text.
    await act(async () => fire(button(container, label), 'onClick'));
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it.each(['reload', 'quit'] as const)('can still %s when the running work cannot be read', async (kind) => {
    const { t, jobs } = modules;
    const { container } = await crash();
    const leave = kind === 'reload' ? reload : mocks.destroy;
    const label = kind === 'reload' ? t.crash.reload : t.dialogs.quitAnyway;
    await act(async () => jobs.useJobs.setState({ jobs: null as never }));
    await act(async () => fire(button(container, label), 'onClick'));
    expect(leave).not.toHaveBeenCalled();
    await act(async () => fire(button(container, label), 'onClick'));
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('does not call quitting "without saving" while only jobs run', async () => {
    const { t, jobs } = modules;
    const { container } = await crash();
    await act(async () => void jobs.startJob({ kind: 'render', title: 'Video', total: null }));
    expect(container.textContent).toContain(t.dialogs.quitAnyway);
    expect(container.textContent).not.toContain(t.crash.quitWithoutSaving);
  });

  it('names the documents that could not be saved', async () => {
    const { t } = modules;
    markDirty();
    mocks.saveAll.mockResolvedValueOnce({ status: 'incomplete', failed: [{ name: 'Chair', message: 'disk full' }], unsaved: ['Table'], textures: ['Rock'] } as never);
    const { container } = await crash();
    await act(async () => fire(button(container, t.crash.saveAll), 'onClick'));
    expect(container.textContent).toContain('Chair');
    expect(container.textContent).toContain('disk full');
    expect(container.textContent).toContain('Table');
    expect(container.textContent).toContain('Rock');
    expect(container.textContent).not.toContain(t.crash.saved);
  });

  it('still offers saving and quitting when it fails itself', async () => {
    const { guard, store } = modules;
    markDirty();
    // A broken preference makes every text lookup of the crash screen throw.
    store.useApp.setState((app) => ({
      preferences: Object.defineProperty({ ...app.preferences }, 'language', {
        get: () => {
          throw new Error('broken preferences');
        },
      }),
    }));
    const { container } = await crash();
    expect(guard.useCrashState.getState().crashed).toBe(true);
    await act(async () => fire(button(container, 'Save All'), 'onClick'));
    expect(mocks.saveAll).toHaveBeenCalled();
    await act(async () => fire(button(container, 'Quit Without Saving'), 'onClick'));
    expect(mocks.destroy).not.toHaveBeenCalled();
    await act(async () => fire(button(container, 'Quit Without Saving'), 'onClick'));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });
});

describe('a failed panel', () => {
  it('replaces only its content and can be retried or closed', async () => {
    const { PanelErrorBoundary } = modules.fallbacks;
    const { t } = modules;
    const onClose = vi.fn();
    let broken = true;
    function Panel() {
      if (broken) throw new Error('panel boom');
      return <span>content</span>;
    }
    const container = dom.container();
    const root = modules.createRoot(container as unknown as Element);
    await act(async () =>
      root.render(
        <>
          <PanelErrorBoundary title="Materials" onClose={onClose}>
            <Panel />
          </PanelErrorBoundary>
          <span>rest of the app</span>
        </>,
      ),
    );
    expect(container.textContent).toContain(t.crash.panelTitle('Materials'));
    expect(container.textContent).toContain('panel boom');
    expect(container.textContent).toContain('rest of the app');
    await act(async () => fire(button(container, t.crash.closePanel), 'onClick'));
    expect(onClose).toHaveBeenCalledTimes(1);
    broken = false;
    await act(async () => fire(button(container, t.crash.retry), 'onClick'));
    expect(container.textContent).toBe('contentrest of the app');
  });
});
