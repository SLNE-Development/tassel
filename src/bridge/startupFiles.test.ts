import { beforeEach, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const state = { tauri: true, startupFiles: [] as string[] };
const opened: string[] = [];

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => state.tauri,
  invoke: async (command: string) => (command === 'startup_files' ? state.startupFiles : ''),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('./openFile', () => ({
  openOrActivate: async (path: string) => {
    opened.push(path);
  },
}));
vi.mock('../ui/toast', () => ({ notifyError: () => {}, notifyInfo: () => {}, notifySuccess: () => {} }));

let local: typeof import('../app/localSettings');
let ui: typeof import('../ui/uiStore');
let startStartupFiles: typeof import('./startupFiles').startStartupFiles;

beforeEach(async () => {
  local = await import('../app/localSettings');
  ui = await import('../ui/uiStore');
  ({ startStartupFiles } = await import('./startupFiles'));
  state.tauri = true;
  state.startupFiles = [];
  opened.length = 0;
  local.resetLocal();
  ui.useUi.setState({ newDocOpen: false });
});

describe('the start behaviour at launch', () => {
  it('opens nothing for "empty"', async () => {
    local.setLocal({ recentFiles: ['D:/a.tessel'] });
    await startStartupFiles();
    expect(opened).toEqual([]);
    expect(ui.useUi.getState().newDocOpen).toBe(false);
  });

  it('opens the last documents', async () => {
    local.setLocal({ startup: 'recent', recentFiles: ['D:/b.tessel', 'D:/a.tessel'] });
    await startStartupFiles();
    expect(opened).toContain('D:/a.tessel');
    expect(opened).toContain('D:/b.tessel');
  });

  it('lets a file handed over by the system suppress the start behaviour', async () => {
    local.setLocal({ startup: 'recent', recentFiles: ['D:/b.tessel'] });
    state.startupFiles = ['D:/handed.tessel'];
    await startStartupFiles();
    expect(opened).toEqual(['D:/handed.tessel']);
    local.setLocal({ startup: 'newModel' });
    await startStartupFiles();
    expect(ui.useUi.getState().newDocOpen).toBe(false);
  });

  it('opens the new-model dialog when no file was handed over', async () => {
    local.setLocal({ startup: 'newModel' });
    await startStartupFiles();
    expect(ui.useUi.getState().newDocOpen).toBe(true);
  });

  it('knows no files in a browser: "last documents" is an empty start there, the dialog still works', async () => {
    state.tauri = false;
    local.setLocal({ startup: 'recent', recentFiles: ['D:/a.tessel'] });
    await startStartupFiles();
    expect(opened).toEqual([]);
    expect(ui.useUi.getState().newDocOpen).toBe(false);
    local.setLocal({ startup: 'newModel' });
    await startStartupFiles();
    expect(ui.useUi.getState().newDocOpen).toBe(true);
  });
});
