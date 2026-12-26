import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { press } from './testKit';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

// The mesh tools of master (dissolve, connect, knife, bridge, rip, slide) and the keys of the knife and slide tool
// (Enter, Escape, Backspace): they are in the shortcut list, can be given any key, and resolve in their context.
// (The generic "can bind every action" test of bindables.test.ts walks `actions`, which holds all of these too.)
// Why not rows in matchShortcut.expected.ts: that table is a locked picture of the default keys by format, painted
// state, work area and mode only. The tool keys depend on a fourth thing, whether a tool runs (state in uiStore), which
// that table has no axis for. Its rows for Enter, Escape and Backspace stay as they were (the context change must not
// move them, and does not: the characterisation test passes unchanged); the tool state is covered below.

const toolActions = ['mesh.dissolve', 'mesh.connect', 'mesh.knife', 'mesh.bridge', 'mesh.rip', 'mesh.slide'];
const toolKeys = ['mesh.tool_confirm', 'mesh.tool_cancel', 'mesh.tool_back'];
const withoutDefaultKey = ['mesh.bridge', 'mesh.slide'];

let kit: {
  bindables: (typeof import('./bindables'))['bindables'];
  matchShortcut: (typeof import('../actions'))['matchShortcut'];
  matchesAction: (typeof import('../actions'))['matchesAction'];
  getAction: (typeof import('../actions'))['getAction'];
  keymap: typeof import('../keymap');
  contexts: typeof import('./contexts');
  ui: (typeof import('../uiStore'))['useUi'];
  useApp: (typeof import('../../app/store'))['useApp'];
  createAppState: (typeof import('../../core/state'))['createAppState'];
};

beforeAll(async () => {
  const actions = await import('../actions');
  kit = {
    ...actions,
    bindables: (await import('./bindables')).bindables,
    keymap: await import('../keymap'),
    contexts: await import('./contexts'),
    ui: (await import('../uiStore')).useUi,
    useApp: (await import('../../app/store')).useApp,
    createAppState: (await import('../../core/state')).createAppState,
  };
}, 60_000);

/** A free document in edit mode in front. */
function editing() {
  const app = kit.createAppState();
  const doc = app.docs[app.activeDocId];
  const state = { ...doc.state, edit: { objectId: 'o', elementMode: 'vertex' as const, vertices: [], edges: [], faces: [] } };
  kit.useApp.setState({ ...app, docs: { [doc.id]: { ...doc, state } } }, true);
}

beforeEach(() => {
  kit.keymap.resetKeymap();
  kit.ui.setState({ knife: null, slide: null });
  editing();
});

describe('the mesh tools in the shortcut list', () => {
  it('has the six tools and the three tool keys, once each, as actions of the mesh group', () => {
    const entries = kit.bindables().filter((b) => b.kind === 'action');
    for (const id of [...toolActions, ...toolKeys]) {
      const found = entries.filter((b) => b.id === id);
      expect(found, id).toHaveLength(1);
      // All under one heading of the list (the mesh group).
      expect(found[0].group, id).toBe(kit.getAction('mesh.dissolve')!.group);
      expect(found[0].title, id).toBeTruthy();
    }
  });

  it('lists the hidden tool keys too (hidden only leaves them out of the command palette)', () => {
    for (const id of toolKeys) {
      expect(kit.getAction(id)?.hidden, id).toBe(true);
      expect(kit.bindables().some((b) => b.id === id), id).toBe(true);
    }
  });

  it('gives Bridge and Slide no default key and the others one', () => {
    for (const id of toolActions) {
      const keys = kit.keymap.effectiveKeys({ id, keys: kit.getAction(id)?.keys });
      if (withoutDefaultKey.includes(id)) expect(keys ?? [], id).toEqual([]);
      else expect(keys?.length, id).toBeGreaterThan(0);
    }
  });

  it.each([...toolActions, ...toolKeys])('can bind %s to a new key, and the key finds it in edit mode', (id) => {
    const action = kit.getAction(id)!;
    // A tool key is only there while a tool runs.
    if (toolKeys.includes(id)) kit.ui.setState({ knife: { docId: 'd', mesh: {} as never, points: [], anchors: [] } });
    kit.keymap.setActionKeys(id, ['Ctrl+Alt+F9']);
    expect(kit.matchesAction(press('F9', { ctrlKey: true, altKey: true }), id)).toBe(true);
    expect(kit.matchShortcut(press('F9', { ctrlKey: true, altKey: true }))?.id).toBe(action.id);
    // The old key no longer does it.
    kit.keymap.setActionKeys(id, []);
    expect(kit.matchShortcut(press('F9', { ctrlKey: true, altKey: true }))?.id).not.toBe(id);
  });
});

describe('the keys of the knife and slide tool', () => {
  it('belong to the mesh tool context, which is ranked over edit mode', () => {
    for (const id of toolKeys) expect(kit.contexts.contextsOf(kit.getAction(id)!, 'edit'), id).toEqual(['mesh_tool']);
    expect(kit.contexts.contexts.mesh_tool.rank).toBeGreaterThan(kit.contexts.contexts.edit.rank);
  });

  it('is active while the knife or the slide runs, not otherwise', () => {
    expect(kit.contexts.contexts.mesh_tool.active()).toBe(false);
    kit.ui.setState({ slide: { docId: 'd', factor: 0 } });
    expect(kit.contexts.contexts.mesh_tool.active()).toBe(true);
    kit.ui.setState({ slide: null, knife: { docId: 'd', mesh: {} as never, points: [], anchors: [] } });
    expect(kit.contexts.contexts.mesh_tool.active()).toBe(true);
  });

  it('resolve Enter, Escape and Backspace while the knife runs, and rebound keys too', () => {
    kit.ui.setState({ knife: { docId: 'd', mesh: {} as never, points: [], anchors: [] } });
    expect(kit.matchShortcut(press('Enter'))?.id).toBe('mesh.tool_confirm');
    expect(kit.matchShortcut(press('Escape'))?.id).toBe('mesh.tool_cancel');
    expect(kit.matchShortcut(press('Backspace'))?.id).toBe('mesh.tool_back');
    kit.keymap.setActionKeys('mesh.tool_confirm', ['F9']);
    expect(kit.matchShortcut(press('F9'))?.id).toBe('mesh.tool_confirm');
    expect(kit.matchShortcut(press('Enter'))?.id).not.toBe('mesh.tool_confirm');
  });

  it('resolve Enter and Escape for the slide, which has no Backspace step', () => {
    kit.ui.setState({ slide: { docId: 'd', factor: 0 } });
    expect(kit.matchShortcut(press('Enter'))?.id).toBe('mesh.tool_confirm');
    expect(kit.matchShortcut(press('Escape'))?.id).toBe('mesh.tool_cancel');
    expect(kit.matchShortcut(press('Backspace'))?.id).not.toBe('mesh.tool_back');
  });

  it('resolve to nothing of the tool when none runs', () => {
    for (const key of ['Enter', 'Escape', 'Backspace']) expect(toolKeys, key).not.toContain(kit.matchShortcut(press(key))?.id);
  });
});
