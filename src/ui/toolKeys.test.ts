import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let actions: (typeof import('./actions'))['actions'];
let matchShortcut: (typeof import('./actions'))['matchShortcut'];
let isAvailable: (typeof import('./actions'))['isAvailable'];
let actionAllowedIn: (typeof import('./actions'))['actionAllowedIn'];
let store: typeof import('../app/store');
let useUi: (typeof import('./uiStore'))['useUi'];
let createAppState: (typeof import('../core/state'))['createAppState'];

beforeAll(async () => {
  ({ actions, matchShortcut, isAvailable, actionAllowedIn } = await import('./actions'));
  store = await import('../app/store');
  ({ useUi } = await import('./uiStore'));
  ({ createAppState } = await import('../core/state'));
});

const press = (key: string, code = key) => ({ key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }) as KeyboardEvent;

beforeEach(async () => {
  store.useApp.setState(createAppState(), true);
  useUi.setState({ knife: null, slide: null });
  await store.execute('scene.add_primitive', { type: 'cube' });
});

const startedKnife = () => ({ docId: store.useApp.getState().activeDocId, mesh: { positions: [], faces: [] }, points: [], anchors: [] });

describe('keys of the knife and slide tools', () => {
  it('K starts the knife in edit mode only; in object mode it still sets a key', async () => {
    expect(matchShortcut(press('k', 'KeyK'))?.id).toBe('timeline.set_key');
    await store.execute('edit.enter');
    expect(matchShortcut(press('k', 'KeyK'))?.id).toBe('mesh.knife');
  });

  it('Enter and Escape belong to the tools only while one runs', async () => {
    await store.execute('edit.enter');
    expect(matchShortcut(press('Enter'))).toBeUndefined();
    expect(matchShortcut(press('Escape'))).toBeUndefined();
    useUi.setState({ knife: startedKnife() });
    expect(matchShortcut(press('Enter'))?.id).toBe('mesh.knife_confirm');
    expect(matchShortcut(press('Escape'))?.id).toBe('mesh.knife_cancel');
    useUi.setState({ knife: null, slide: { docId: store.useApp.getState().activeDocId, factor: 0 } });
    expect(matchShortcut(press('Enter'))?.id).toBe('mesh.knife_confirm');
  });

  it('are offered in edit mode of free documents, stand for their commands and are hidden or listed accordingly', async () => {
    const byId = (id: string) => actions.find((a) => a.id === id)!;
    for (const id of ['mesh.knife', 'mesh.slide', 'mesh.knife_confirm', 'mesh.knife_cancel']) {
      expect(byId(id), id).toBeDefined();
      expect(actionAllowedIn(byId(id), 'free')).toBe(true);
    }
    expect(actionAllowedIn(byId('mesh.knife'), 'minecraft_java')).toBe(false);
    expect(byId('mesh.knife').command).toBe('mesh.knife');
    expect(byId('mesh.slide').command).toBe('mesh.slide');
    expect(byId('mesh.knife_confirm').hidden).toBe(true);
    expect(byId('mesh.knife_cancel').hidden).toBe(true);
    // Not in object mode, whatever runs.
    useUi.setState({ knife: startedKnife() });
    expect(isAvailable(byId('mesh.knife_confirm'))).toBe(false);
    useUi.setState({ knife: null });
    await store.execute('edit.enter');
    expect(isAvailable(byId('mesh.knife_confirm'))).toBe(false);
    useUi.setState({ knife: startedKnife() });
    expect(isAvailable(byId('mesh.knife_confirm'))).toBe(true);
  });
});
