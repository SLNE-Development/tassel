import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockLayout, PanelDefaults } from './model';
import * as model from './model';
import { isUntouchedV1, migrateCurrentV1, migrateSavedV1, parseLayoutV1 } from './migrate';

/** The panels as they are registered today, reduced to what the model needs. */
const sidebar = { side: 'right', column: 'sidebar', width: 272 } as const;
const column = (id: string, side: 'left' | 'right', order: number, name = id): PanelDefaults => ({ id, side, column: name, group: name, order, open: false });
const defs: PanelDefaults[] = [
  column('projects', 'left', 10),
  { id: 'timeline', side: 'bottom', column: 'bottom', group: 'timeline', order: 15 },
  column('library', 'left', 20),
  column('history', 'right', 25),
  column('activity', 'right', 26),
  { ...sidebar, id: 'outliner', group: 'top', order: 30, weight: 2 },
  { ...sidebar, id: 'properties', group: 'bottom', order: 40, weight: 3 },
  { ...sidebar, id: 'paint', group: 'bottom', order: 41, weight: 3 },
  { ...sidebar, id: 'pixel', group: 'bottom', order: 42, weight: 3 },
  { ...sidebar, id: 'display', group: 'bottom', order: 43, weight: 3 },
];

/** What version 1 stored for a user who never arranged anything. */
function untouched(): Record<string, any> {
  const group = (id: string, panels: string[], weight: number) => ({ id, panels, active: panels[0], weight, collapsed: false });
  const place = (side: string, id: string) => ({ side, columnId: id, columnIndex: 0, groupId: id, groupIndex: 0, width: 272 });
  return {
    version: 1,
    left: [],
    right: [{ id: 'sidebar', width: 272, groups: [group('top', ['outliner'], 2), group('bottom', ['properties', 'paint', 'pixel', 'display'], 3)] }],
    closed: { projects: place('left', 'projects'), library: place('left', 'library'), history: place('right', 'history'), activity: place('right', 'activity') },
    known: ['projects', 'library', 'history', 'activity', 'outliner', 'properties', 'paint', 'pixel', 'display'],
  };
}
/** The same, after the user moved the library under the sidebar's outliner. */
function arranged(): Record<string, any> {
  const raw = untouched();
  raw.right[0].groups.splice(1, 0, { id: 'mine', panels: ['library'], active: 'library', weight: 1, collapsed: false });
  delete raw.closed.library;
  return raw;
}

const v1 = (raw: unknown) => parseLayoutV1(raw)!;
const timeline = (layout: DockLayout) => model.locatePanel(layout, 'timeline')?.side ?? (layout.closed.timeline ? 'closed' : 'unknown');

describe('version 1 layouts', () => {
  it('reads only version 1', () => {
    expect(parseLayoutV1(model.defaultLayout(defs))).toBeNull();
    expect(parseLayoutV1(null)).toBeNull();
    expect(v1(untouched()).bottom.groups).toEqual([]);
  });

  it('tells an untouched default from an arranged one', () => {
    expect(isUntouchedV1(v1(untouched()))).toBe(true);
    const wider = untouched();
    wider.right[0].width = 400;
    wider.right[0].groups[0].weight = 5;
    expect(isUntouchedV1(v1(wider))).toBe(true);
    expect(isUntouchedV1(v1(arranged()))).toBe(false);
    const collapsed = untouched();
    collapsed.right[0].groups[0].collapsed = true;
    expect(isUntouchedV1(v1(collapsed))).toBe(false);
    const movedWhileClosed = untouched();
    movedWhileClosed.closed.history.columnId = 'elsewhere';
    expect(isUntouchedV1(v1(movedWhileClosed))).toBe(false);
  });

  it('knows every panel of version 1 as the default, closed where it was', () => {
    const raw = untouched();
    const place = (side: string, id: string) => ({ side, columnId: id, columnIndex: 0, groupId: id, groupIndex: 0, width: 300 });
    Object.assign(raw.closed, {
      assets: place('left', 'assets'),
      'animation-tools': place('right', 'animation'),
      scripts: place('right', 'agent'),
      checks: place('right', 'agent'),
      'asset-generator': place('right', 'studio'),
    });
    raw.known.push('assets', 'animation-tools', 'scripts', 'checks', 'asset-generator');
    expect(isUntouchedV1(v1(raw))).toBe(true);
  });

  it.each([
    { name: 'untouched, flag never set', raw: untouched, flag: null, expected: 'bottom' },
    { name: 'untouched, timeline shown', raw: untouched, flag: true, expected: 'bottom' },
    { name: 'untouched, timeline closed', raw: untouched, flag: false, expected: 'closed' },
    { name: 'arranged, flag never set', raw: arranged, flag: null, expected: 'closed' },
    { name: 'arranged, timeline shown', raw: arranged, flag: true, expected: 'bottom' },
    { name: 'arranged, timeline closed', raw: arranged, flag: false, expected: 'closed' },
  ])('places the timeline: $name', ({ raw, flag, expected }) => {
    expect(timeline(migrateCurrentV1(v1(raw()), flag, defs))).toBe(expected);
  });

  it('keeps an arrangement, its sizes and the closed places', () => {
    const raw = arranged();
    raw.right[0].width = 500;
    const layout = migrateCurrentV1(v1(raw), true, defs);
    expect(layout.right[0].width).toBe(500);
    expect(layout.right[0].groups.map((g) => g.panels)).toEqual([['outliner'], ['library'], ['properties', 'paint', 'pixel', 'display']]);
    expect(layout.closed.history).toMatchObject({ side: 'right', columnId: 'history' });
    expect(migrateSavedV1(v1(raw), null).right).toEqual(v1(raw).right);
  });

  it('gives an untouched layout the new default with the sizes the user dragged', () => {
    const raw = untouched();
    raw.right[0].width = 400;
    const layout = migrateCurrentV1(v1(raw), null, defs);
    expect(layout.right[0].width).toBe(400);
    expect({ ...layout, right: [] }).toEqual({ ...model.defaultLayout(defs), right: [] });
  });
});

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, String(value));
  removeItem = (key: string) => void this.data.delete(key);
}

describe('start-up with stored data', () => {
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

  async function start() {
    const store = await import('./layoutStore');
    const registry = await import('./registry');
    for (const def of defs) registry.registerPanel({ ...def, title: () => def.id, icon: null as never, component: () => null });
    store.initLayout();
    const has = (id: string) => model.isPanelOpen(store.useLayout.getState().layout, id);
    return { ...store, has };
  }
  const stored = () => JSON.parse(storage.getItem('tessel.layout.v2')!);

  it('puts an arranged layout into every work area, and leaves version 1 untouched', async () => {
    const text = JSON.stringify({ version: 1, layout: arranged(), saved: { Mine: arranged() }, current: 'Mine' });
    storage.setItem('tessel.layout', text);
    storage.setItem('tessel.timeline.open', '1');
    let s = await start();
    expect(Object.keys(stored().areas).sort()).toEqual(['display', 'modeling', 'paint', 'uv']);
    for (const area of ['modeling', 'uv', 'paint', 'display']) {
      s.showArea(area);
      expect([s.has('library'), s.has('timeline')]).toEqual([true, true]);
    }
    // A work area added later starts with its default.
    s.showArea('invented');
    expect(s.has('library')).toBe(false);
    expect(s.useLayout.getState()).toMatchObject({ current: 'Mine' });
    expect(s.useLayout.getState().saved.Mine.bottom.groups[0].panels).toEqual(['timeline']);
    s.closePanel('timeline');
    vi.advanceTimersByTime(300);
    expect(storage.getItem('tessel.layout')).toBe(text);
    // Version 2 wins from now on.
    s.showArea('uv');
    s.closePanel('library');
    vi.advanceTimersByTime(300);
    vi.resetModules();
    s = await start();
    expect(s.has('library')).toBe(true);
    s.showArea('uv');
    expect(s.has('library')).toBe(false);
  });

  it('leaves an untouched layout without entries, so that later defaults reach it', async () => {
    storage.setItem('tessel.layout', JSON.stringify({ version: 1, layout: untouched(), saved: {}, current: null }));
    const s = await start();
    expect(s.has('timeline')).toBe(true);
    expect(stored().areas).toEqual({});
  });

  it.each([
    { flag: null, open: true },
    { flag: '1', open: true },
    { flag: '0', open: false },
  ])('shows the timeline on a fresh start unless it was closed before ($flag)', async ({ flag, open }) => {
    if (flag) storage.setItem('tessel.timeline.open', flag);
    // The timeline binds to the real flag store, as in the app.
    const { usePlayback, setTimelineOpen } = await import('../../app/playback');
    const registry = await import('./registry');
    const store = await import('./layoutStore');
    registry.registerPanel({
      ...defs[1],
      title: () => 'timeline',
      icon: null as never,
      component: () => null,
      binding: { isOpen: () => usePlayback.getState().timelineOpen, setOpen: setTimelineOpen, subscribe: (l) => usePlayback.subscribe(l) },
    });
    store.initLayout();
    expect(model.isPanelOpen(store.useLayout.getState().layout, 'timeline')).toBe(open);
    store.showArea('uv');
    expect(model.isPanelOpen(store.useLayout.getState().layout, 'timeline')).toBe(open);
  });

  it('starts with the default when version 1 is broken, without touching it', async () => {
    storage.setItem('tessel.layout', '{not json');
    const s = await start();
    vi.advanceTimersByTime(300);
    expect(s.has('outliner')).toBe(true);
    expect(storage.getItem('tessel.layout')).toBe('{not json');
  });

  it('sets broken version 2 data aside and falls back to version 1', async () => {
    storage.setItem('tessel.layout', JSON.stringify({ version: 1, layout: arranged(), saved: {}, current: null }));
    storage.setItem('tessel.layout.v2', '{"version":2,');
    const s = await start();
    expect(s.has('library')).toBe(true);
    expect(storage.getItem('tessel.layout.v2.broken')).toBe('{"version":2,');
    expect(Object.keys(stored().areas)).toContain('modeling');
  });
});
