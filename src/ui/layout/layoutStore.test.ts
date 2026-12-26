import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';
import type { PanelDef } from './registry';

// The store reads and writes localStorage and starts once per module, so each test loads fresh modules.

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, String(value));
  removeItem = (key: string) => void this.data.delete(key);
}

let storage: MemoryStorage;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const Nothing = () => null;

const panel = (id: string, extra: Partial<PanelDef> = {}): PanelDef => ({
  id,
  title: () => id,
  icon: Nothing as never,
  component: Nothing,
  side: 'right',
  column: 'sidebar',
  group: id,
  order: 10,
  ...extra,
});

async function load() {
  // Fresh modules each time: a second load is a restart, with the same storage.
  vi.resetModules();
  const store = await import('./layoutStore');
  const registry = await import('./registry');
  const model = await import('./model');
  return { ...store, ...registry, model };
}

describe('layout store', () => {
  it('starts with the default layout and saves changes after they settle', async () => {
    const { registerPanel, initLayout, useLayout, closePanel, STORAGE_KEY, model } = await load();
    registerPanel(panel('outliner'));
    registerPanel(panel('properties', { order: 20 }));
    initLayout();
    expect(model.isPanelOpen(useLayout.getState().layout, 'outliner')).toBe(true);
    closePanel('outliner');
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
    vi.advanceTimersByTime(300);
    const stored = JSON.parse(storage.getItem(STORAGE_KEY)!);
    expect(model.isPanelOpen(stored.areas.modeling, 'outliner')).toBe(false);
  });

  it('restores the stored layout and saved layouts on the next start', async () => {
    let s = await load();
    s.registerPanel(panel('outliner'));
    s.registerPanel(panel('properties', { order: 20 }));
    s.initLayout();
    s.setColumnWidth('sidebar', 400);
    s.saveLayout('  Wide   one ');
    s.resetLayout();
    vi.advanceTimersByTime(300);

    s = await load();
    s.registerPanel(panel('outliner'));
    s.registerPanel(panel('properties', { order: 20 }));
    s.initLayout();
    const state = s.useLayout.getState();
    expect(state.layout.right[0].width).toBe(272);
    expect(Object.keys(state.saved)).toEqual(['Wide one']);
    expect(state.current).toBeNull();
    s.applyLayout('Wide one');
    expect(s.useLayout.getState().layout.right[0].width).toBe(400);
    expect(s.useLayout.getState().current).toBe('Wide one');
    s.deleteLayout('Wide one');
    expect(s.useLayout.getState()).toMatchObject({ saved: {}, current: null });
  });

  it('falls back to the default layout when the stored one is unreadable', async () => {
    storage.setItem('tessel.layout.v2', '{not json');
    const { registerPanel, initLayout, useLayout, model } = await load();
    registerPanel(panel('outliner'));
    initLayout();
    expect(model.isPanelOpen(useLayout.getState().layout, 'outliner')).toBe(true);
    expect(storage.getItem('tessel.layout.v2.broken')).toBe('{not json');
  });

  it('places a panel registered after start-up at its default place', async () => {
    const { registerPanel, initLayout, useLayout, model } = await load();
    registerPanel(panel('outliner'));
    initLayout();
    registerPanel(panel('history', { group: 'outliner', order: 20 }));
    expect(model.locatePanel(useLayout.getState().layout, 'history')?.group.panels).toEqual(['outliner', 'history']);
  });

  it('keeps a bound store and the layout in step, both ways', async () => {
    const { registerPanel, initLayout, useLayout, closePanel, openPanel, model } = await load();
    const projects = create(() => ({ open: true }));
    registerPanel(
      panel('projects', {
        side: 'left',
        column: 'projects',
        open: false,
        binding: {
          isOpen: () => projects.getState().open,
          setOpen: (open) => projects.setState({ open }),
          subscribe: (listener) => projects.subscribe(listener),
        },
      }),
    );
    initLayout();
    // The layout decides at start-up: the panel is closed there, so the store is closed.
    expect(model.isPanelOpen(useLayout.getState().layout, 'projects')).toBe(false);
    expect(projects.getState().open).toBe(false);
    projects.setState({ open: true });
    expect(model.isPanelOpen(useLayout.getState().layout, 'projects')).toBe(true);
    closePanel('projects');
    expect(projects.getState().open).toBe(false);
    projects.setState({ open: true });
    expect(model.isPanelOpen(useLayout.getState().layout, 'projects')).toBe(true);
    openPanel('projects');
    expect(projects.getState().open).toBe(true);
  });

  it('lets a stored layout win over a bound store', async () => {
    let s = await load();
    s.registerPanel(panel('outliner'));
    s.initLayout();
    s.setColumnWidth('sidebar', 300);
    vi.advanceTimersByTime(300);
    s = await load();
    const projects = create(() => ({ open: true }));
    s.registerPanel(panel('outliner'));
    s.registerPanel(
      panel('projects', {
        side: 'left',
        column: 'projects',
        open: false,
        binding: { isOpen: () => projects.getState().open, setOpen: (open) => projects.setState({ open }), subscribe: (l) => projects.subscribe(l) },
      }),
    );
    s.initLayout();
    // The stored layout had never seen the panel, so it gets its default place: closed.
    expect(s.model.isPanelOpen(s.useLayout.getState().layout, 'projects')).toBe(false);
    expect(projects.getState().open).toBe(false);
  });
});

describe('stored layouts', () => {
  it('cleans names', async () => {
    const { cleanName, MAX_NAME_LENGTH } = await load();
    expect(cleanName('  a \n b ')).toBe('a b');
    expect(cleanName('   ')).toBe('');
    expect(cleanName('x'.repeat(100))).toHaveLength(MAX_NAME_LENGTH);
  });

  it('round-trips and drops broken saved layouts', async () => {
    const { parseStoredLayouts, serializeLayouts, model } = await load();
    const layout = model.defaultLayout([{ id: 'a', side: 'left', column: 'c', group: 'g', order: 1 }]);
    const text = serializeLayouts({ layout, area: 'uv', areas: { paint: layout }, saved: { Mine: layout }, current: 'Mine' });
    expect(parseStoredLayouts(JSON.parse(text))).toEqual({ version: 2, areas: { paint: layout, uv: layout }, saved: { Mine: layout }, current: 'Mine', lost: 0 });
    const broken = { version: 2, areas: { uv: layout, paint: 3 }, saved: { Bad: { version: 9 }, '   ': layout }, current: 'Bad' };
    expect(parseStoredLayouts(broken)).toEqual({ version: 2, areas: { uv: layout }, saved: {}, current: null, lost: 3 });
    expect(parseStoredLayouts({ version: 1, layout })).toBeNull();
  });

  it('ignores saved panels that no longer exist, also as the active tab', async () => {
    const { parseStoredLayouts, serializeLayouts, isShown, model } = await load();
    const defs = [panel('outliner'), panel('properties', { order: 20 })];
    const saved = model.defaultLayout([...defs, panel('gone', { group: 'properties', order: 30 }), panel('alone', { side: 'left', order: 40 })]);
    saved.right[0].groups[1].active = 'gone';
    const parsed = parseStoredLayouts(JSON.parse(serializeLayouts({ layout: saved, area: 'modeling', areas: {}, saved: {}, current: null })))!;
    const layout = model.reconcile(parsed.areas.modeling, defs);
    const context = { format: 'free' } as Parameters<typeof isShown>[1];
    const shown = [...layout.left, ...layout.right].flatMap((c) => c.groups).map((g) => g.panels.filter((id) => isShown(defs.find((d) => d.id === id), context))).filter((ids) => ids.length > 0);
    expect(shown).toEqual([['outliner'], ['properties']]);
  });
});

describe('saving before the window goes', () => {
  const stored = () => JSON.parse(storage.getItem('tessel.layout.v2') ?? 'null');

  async function start() {
    const s = await load();
    s.registerPanel(panel('outliner'));
    s.initLayout();
    return s;
  }

  it('writes a waiting change at once, and nothing when none is waiting', async () => {
    const s = await start();
    s.flushLayout();
    expect(stored()).toBeNull();
    s.closePanel('outliner');
    s.flushLayout();
    expect(s.model.isPanelOpen(stored().areas.modeling, 'outliner')).toBe(false);
    storage.data.clear();
    vi.advanceTimersByTime(300);
    expect(stored()).toBeNull();
  });

  it('writes on pagehide', async () => {
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const s = await start();
    s.closePanel('outliner');
    window.dispatchEvent(new Event('pagehide'));
    expect(s.model.isPanelOpen(stored().areas.modeling, 'outliner')).toBe(false);
  });

  it('writes on quitting and on a close that needs no question', async () => {
    const window = { destroy: vi.fn(async () => {}), request: undefined as undefined | ((event: unknown) => void) };
    vi.doMock('@tauri-apps/api/core', async (original) => ({ ...(await original<object>()), isTauri: () => true }));
    vi.doMock('@tauri-apps/api/window', () => ({
      getCurrentWindow: () => ({
        destroy: window.destroy,
        onCloseRequested: async (handler: (event: unknown) => void) => void (window.request = handler),
      }),
    }));
    // The guard also watches `beforeunload` of the page.
    vi.stubGlobal('window', new EventTarget());
    const s = await start();
    const guard = await import('../closeGuard');
    guard.installCloseGuard();
    s.closePanel('outliner');
    guard.quitNow();
    expect(s.model.isPanelOpen(stored().areas.modeling, 'outliner')).toBe(false);
    s.openPanel('outliner');
    window.request!({ preventDefault: () => {} });
    expect(s.model.isPanelOpen(stored().areas.modeling, 'outliner')).toBe(true);
    vi.doUnmock('@tauri-apps/api/core');
    vi.doUnmock('@tauri-apps/api/window');
  });
});

describe('work areas', () => {
  /** The panels with a flag of their own, as registered by the app: history (closed by default) and timeline (open, at the bottom). */
  const flags = () => ({ history: create(() => ({ open: false })), library: create(() => ({ open: false })), timeline: create(() => ({ open: true })) });
  type Flags = ReturnType<typeof flags>;
  const bound = (store: Flags[keyof Flags]) => ({ isOpen: () => store.getState().open, setOpen: (open: boolean) => store.setState({ open }), subscribe: (l: () => void) => store.subscribe(l) });

  async function start(stores = flags()) {
    const s = await load();
    const { useApp } = await import('../../app/store');
    s.registerPanel(panel('outliner'));
    s.registerPanel(panel('history', { column: 'history', order: 20, open: false, binding: bound(stores.history) }));
    s.registerPanel(panel('library', { side: 'left', column: 'library', order: 25, open: false, binding: bound(stores.library) }));
    s.registerPanel(panel('timeline', { side: 'bottom', column: 'bottom', order: 30, binding: bound(stores.timeline) }));
    s.initLayout();
    const open = () => ['history', 'library', 'timeline'].filter((id) => s.model.isPanelOpen(s.useLayout.getState().layout, id));
    const flagged = () => (['history', 'library', 'timeline'] as const).filter((id) => stores[id].getState().open);
    return { ...s, stores, open, flagged, useApp };
  }
  const settle = () => vi.advanceTimersByTime(300);

  it('keeps each area its own panels, and the flags follow the area on screen without being written back', async () => {
    const s = await start();
    s.openPanel('history');
    s.showArea('invented');
    expect(s.open()).toEqual(['timeline']);
    expect(s.flagged()).toEqual(['timeline']);
    s.openPanel('library');
    s.stores.timeline.setState({ open: false });
    s.showArea('modeling');
    expect(s.open()).toEqual(['history', 'timeline']);
    expect(s.flagged()).toEqual(['history', 'timeline']);
    s.showArea('invented');
    expect(s.open()).toEqual(['library']);
    expect(s.flagged()).toEqual(['library']);
  });

  it('follows the work area of the app and restores every area after a reload', async () => {
    let s = await start();
    s.openPanel('history');
    s.useApp.setState({ workspace: 'uv' });
    expect(s.useLayout.getState().area).toBe('uv');
    s.closePanel('timeline');
    settle();
    s = await start();
    expect(s.open()).toEqual(['timeline', 'history'].sort());
    s.showArea('uv');
    expect(s.open()).toEqual([]);
    expect(s.flagged()).toEqual([]);
    // A name this version does not know stays stored.
    s.showArea('later');
    s.openPanel('library');
    settle();
    s = await start();
    s.showArea('later');
    expect(s.open()).toEqual(['library', 'timeline']);
  });

  it('does not store an area the user has not changed', async () => {
    const s = await start();
    s.showArea('uv');
    s.showArea('paint');
    s.openPanel('history');
    s.showArea('modeling');
    settle();
    expect(Object.keys(JSON.parse(storage.getItem('tessel.layout.v2')!).areas)).toEqual(['paint']);
  });

  it('resets, saves and applies on the area on screen only', async () => {
    const s = await start();
    s.openPanel('history');
    s.saveLayout('With history');
    s.showArea('uv');
    s.openPanel('library');
    s.applyLayout('With history');
    expect(s.open()).toEqual(['history', 'timeline']);
    s.resetLayout();
    expect(s.open()).toEqual(['timeline']);
    s.showArea('modeling');
    expect(s.open()).toEqual(['history', 'timeline']);
  });

  it('uses the differing defaults of an area', async () => {
    const s = await start();
    s.registerPanel(panel('tools', { column: 'tools', order: 40, open: false, areas: { invented: { open: true } } }));
    expect(s.model.isPanelOpen(s.useLayout.getState().layout, 'tools')).toBe(false);
    s.showArea('invented');
    expect(s.model.isPanelOpen(s.useLayout.getState().layout, 'tools')).toBe(true);
  });
});
