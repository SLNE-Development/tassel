// A linked asset on a network share that was not chosen (#339): the user is told once, and the link stays.
import { beforeAll, describe, expect, it, vi } from 'vitest';

const polls: (() => void)[] = [];
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {}, setInterval: (poll: () => void) => polls.push(poll) });
vi.stubGlobal('document', { hidden: false, hasFocus: () => true });
const backend = vi.hoisted(() => ({ calls: [] as string[], times: [] as (number | null)[], refused: true }));
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: vi.fn(async (command: string, args: { paths: string[] }) => {
    backend.calls.push(command);
    if (command === 'project_file_times') return args.paths.map((_, i) => backend.times[i] ?? null);
    if (command === 'refused_paths') return args.paths.map(() => backend.refused);
    throw new Error('unexpected ' + command);
  }),
}));
const toast = vi.hoisted(() => ({ notifyError: vi.fn(), notifyInfo: vi.fn() }));
vi.mock('../ui/toast', () => toast);

let store: typeof import('../app/store');

const path = String.raw`\\other\share\chair.tessel`;

beforeAll(async () => {
  store = await import('../app/store');
  (await import('./assets')).startAssetWatch();
}, 60_000);

/** Gives the active document an asset linked to `path`. */
function linkAsset(): void {
  store.useApp.setState((app) => {
    const doc = app.docs[app.activeDocId];
    const asset = { id: 'a', name: 'chair', path, tags: [] };
    return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, assets: { a: asset } } } } } as never;
  });
}

const link = () => Object.values(store.useApp.getState().docs)[0].state.assets?.a.path;

async function poll(): Promise<void> {
  polls[0]();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('refused linked assets', () => {
  it('are reported once per document and path, and stay linked', async () => {
    linkAsset();
    await poll();
    await poll();
    expect(toast.notifyError).toHaveBeenCalledTimes(1);
    const message = String(toast.notifyError.mock.calls[0][0]);
    const { getT } = await import('../i18n');
    expect(message).toBe(getT().prefabs.linkRefused(path));
    const { en } = await import('../i18n/en');
    for (const part of [path, 'choose the file again', 'local drive']) expect(en.prefabs.linkRefused(path)).toContain(part);
    expect(link()).toBe(path);
    // Asked about once only.
    expect(backend.calls.filter((c) => c === 'refused_paths')).toHaveLength(1);
  });

  it('are reloaded once their share was chosen', async () => {
    const execute = vi.spyOn(store, 'execute').mockResolvedValue(undefined);
    backend.times = [5];
    await poll();
    expect(execute).toHaveBeenCalledWith('asset.reload', { asset: 'a' }, expect.anything());
    execute.mockRestore();
  });
});

describe('a missing linked asset', () => {
  it('is not reported as refused', async () => {
    toast.notifyError.mockClear();
    backend.times = [];
    backend.refused = false;
    store.useApp.setState((app) => {
      const doc = app.docs[app.activeDocId];
      const assets = { b: { id: 'b', name: 'gone', path: '/gone.tessel', tags: [] } };
      return { ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, assets } } } } as never;
    });
    backend.calls.length = 0;
    await poll();
    await poll();
    expect(toast.notifyError).not.toHaveBeenCalled();
    expect(backend.calls.filter((c) => c === 'refused_paths')).toHaveLength(1);
  });
});
