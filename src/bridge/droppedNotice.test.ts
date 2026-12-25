// Opening a file with data of removed features says so, whoever opens it (saving would lose the data for good).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execute, services, useApp } from '../app/store';
import { createAppState } from '../core/state';
import { serializeProject } from '../core/project';
import { droppedNotice } from '../ui/droppedNotice';
import { openDroppedFiles } from '../ui/modelImport/modelImportFlows';
import { en } from '../i18n/en';
import { toastManager } from '../ui/toast';

const responses: { ok: boolean; result: unknown; error: string | null }[] = [];
/** What the fake backend and file dialog give: the text of asset files and the file picked for an import. */
const disk = { text: '', picked: '' };

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, response: (typeof responses)[number]) => {
    if (command === 'read_binary_file') return Buffer.from(disk.text).toString('base64');
    responses.push(response);
  },
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: async () => disk.picked, save: async () => null }));

const { handleCall } = await import('./mcp');
// The UI modules read `window` while loading (the pointer position of the unwrap menu); tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
const { runAction } = await import('../ui/actions');

const call = async (command: string, params?: unknown) => {
  await handleCall({ requestId: 'r', command, params });
  return responses.at(-1)!;
};

const rewritten = 'Saving removes it from the file for good.';
const unchanged = 'The file itself stays unchanged until it is opened and saved.';
const zoomWarning = 'The zoom chain was dropped: Tessel no longer supports zoom chains.';

/** A project file with one cube, as an older version wrote it (with a zoom chain) or as this one does. */
async function file(old = true): Promise<string> {
  const before = useApp.getState();
  await execute('scene.add_primitive', { type: 'cube' });
  const state = useApp.getState();
  const json = JSON.parse(serializeProject(state.docs[state.activeDocId])) as object;
  useApp.setState(before, true);
  return JSON.stringify(old ? { ...json, zoomChain: {} } : json);
}

/** The notices raised from now on. */
function watchToasts() {
  const add = vi.spyOn(toastManager, 'add');
  return () => add.mock.calls.map(([toast]) => toast).filter((toast) => toast.timeout === 0);
}

beforeEach(() => {
  useApp.setState(createAppState(), true);
  services.notices = droppedNotice;
  services.assetFiles = { read: async () => disk.text };
  useApp.setState((app) => ({ ...app, preferences: { ...app.preferences, language: 'en' } }));
  responses.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  services.notices = null;
  services.assetFiles = null;
});

describe('dropped content of a file an agent opens', () => {
  it('is shown to the user on document.load', async () => {
    const json = await file();
    const notices = watchToasts();
    const response = await call('document.load', { json, filePath: 'C:/a/old.tessel', name: 'old' });
    expect(response.result).toMatchObject({ warnings: [zoomWarning] });
    expect(notices()).toEqual([{ type: 'info', title: 'Content dropped from “old”', description: `${zoomWarning} ${en.files.droppedHint}`, timeout: 0, id: expect.any(String) }]);
    expect(en.files.droppedHint).toContain(rewritten);
  });

  it('is shown to the user on asset.open', async () => {
    disk.text = await file();
    await execute('asset.define', { path: 'C:/a/crate.tessel' });
    const notices = watchToasts();
    const response = await call('asset.open', { asset: 'crate' });
    expect(response.result).toMatchObject({ warnings: [zoomWarning] });
    expect(notices()).toHaveLength(1);
    expect(notices()[0].description).toContain(rewritten);
  });

  it('is shown on asset.define and asset.reload, which leave the file as it is', async () => {
    disk.text = await file();
    const notices = watchToasts();
    for (const [command, params] of [['asset.define', { path: 'C:/a/crate.tessel' }], ['asset.reload', { asset: 'crate' }]] as const) {
      const response = await call(command, params);
      expect(response.result).toMatchObject({ name: 'crate', warnings: [zoomWarning] });
    }
    expect(notices()).toHaveLength(2);
    for (const notice of notices()) {
      expect(notice.title).toBe('Content dropped from “crate”');
      expect(notice.description).toContain(unchanged);
      expect(notice.description).not.toContain(rewritten);
    }
  });

  it('raises nothing for a current file', async () => {
    disk.text = await file(false);
    const notices = watchToasts();
    for (const [command, params] of [['document.load', { json: disk.text }], ['asset.define', { path: 'C:/a/crate.tessel' }], ['asset.reload', { asset: 'crate' }], ['asset.open', { asset: 'crate' }]] as const) {
      const response = await call(command, params);
      expect(response.ok, command).toBe(true);
      expect(response.result, command).not.toHaveProperty('warnings');
    }
    expect(notices()).toEqual([]);
  });

  it('does not fail the command when the notice does', async () => {
    services.notices = { droppedData: () => { throw new Error('no toasts'); } };
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await call('document.load', { json: await file() });
    expect(response).toMatchObject({ ok: true, result: { warnings: [zoomWarning] } });
  });
});

describe('dropped content of a file the user opens or imports', () => {
  it('is shown once for a project dropped onto the window', async () => {
    const json = await file();
    const notices = watchToasts();
    await openDroppedFiles([new File([json], 'old.tessel')]);
    expect(notices()).toHaveLength(1);
  });

  it('is shown once on import, and not repeated among the import notes', async () => {
    disk.text = await file();
    disk.picked = 'C:/a/old.tessel';
    const add = vi.spyOn(toastManager, 'add');
    await runAction('file.import');
    const texts = add.mock.calls.map(([toast]) => String(toast.description));
    expect(texts.filter((text) => text.includes(zoomWarning))).toHaveLength(1);
    expect(texts.find((text) => text.includes(zoomWarning))).toContain(unchanged);
  });
});
