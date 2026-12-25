import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as model from './model';
import type { DockLayout, PanelDefaults } from './model';

// Stored layouts of before the workbench, read the way the app reads them (`initLayout`, with the panels as the app registers them).

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (key: string) => this.data.get(key) ?? null;
  setItem = (key: string, value: string) => void this.data.set(key, String(value));
  removeItem = (key: string) => void this.data.delete(key);
}

const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} };

let storage: MemoryStorage;
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  storage = new MemoryStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {}, matchMedia: () => media });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function start() {
  const registry = await import('./registry');
  (await import('./panels')).registerBuiltInPanels();
  const store = await import('./layoutStore');
  store.initLayout();
  return { ...store, defs: [...registry.getPanels()] as PanelDefaults[] };
}

const tabs = (layout: DockLayout, side: 'left' | 'right') => layout[side].map((c) => c.groups.map((g) => g.panels));
const place = (side: string, id: string, width: number) => ({ side, columnId: id, columnIndex: 0, groupId: id, groupIndex: 0, width });

/** The panels as the dock PR registered them: the outliner over the properties in one column, assets closed on their own. */
function dockDefaults(defs: PanelDefaults[]): PanelDefaults[] {
  const sidebar = { side: 'right', column: 'sidebar', width: 272 } as const;
  return defs
    .filter((d) => !['mesh', 'material', 'materials', 'render'].includes(d.id))
    .map((d) => {
      if (d.id === 'outliner') return { ...d, ...sidebar, group: 'top', weight: 2, order: 30 };
      if (['properties', 'paint', 'pixel', 'display'].includes(d.id)) return { ...d, ...sidebar, group: 'bottom', weight: 3 };
      if (d.id === 'assets') return { ...d, side: 'left', column: 'assets', group: 'assets', order: 22, width: 260, open: false };
      return d;
    });
}

const v1Group = (id: string, panels: string[], weight: number) => ({ id, panels, active: panels[0], weight, collapsed: false });
const v1 = (groups: ReturnType<typeof v1Group>[], width = 272) => ({
  version: 1,
  left: [],
  right: [{ id: 'sidebar', width, groups }],
  closed: { assets: place('left', 'assets', 260), library: place('left', 'library', 272), projects: place('left', 'projects', 248) },
  known: ['outliner', 'properties', 'paint', 'pixel', 'display', 'library', 'projects', 'assets'],
});

describe('stored layouts', () => {
  it('give an untouched version 1 layout the new default, and store nothing for it', async () => {
    const untouched = v1([v1Group('top', ['outliner'], 2), v1Group('bottom', ['properties', 'paint', 'pixel', 'display'], 3)]);
    storage.setItem('tessel.layout', JSON.stringify({ version: 1, layout: untouched, saved: {}, current: null }));
    const s = await start();
    const layout = s.useLayout.getState().layout;
    expect(tabs(layout, 'left')).toEqual([[['outliner'], ['materials', 'assets']]]);
    expect(tabs(layout, 'right')).toEqual([[['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display']]]);
    expect(JSON.parse(storage.getItem('tessel.layout.v2') ?? '{"areas":{}}').areas).toEqual({});
  });

  it('keep a changed version 1 layout and add mesh and material as tabs, materials closed beside the closed assets', async () => {
    const changed = v1([v1Group('top', ['outliner'], 2), v1Group('mine', ['library'], 1), v1Group('bottom', ['properties', 'paint', 'pixel', 'display'], 3)], 300);
    delete (changed.closed as Record<string, unknown>).library;
    storage.setItem('tessel.layout', JSON.stringify({ version: 1, layout: changed, saved: {}, current: null }));
    const s = await start();
    for (const area of ['modeling', 'uv', 'paint', 'display']) {
      s.showArea(area);
      const layout = s.useLayout.getState().layout;
      expect(layout.right[0].width).toBe(300);
      expect(tabs(layout, 'right')).toEqual([[['outliner'], ['library'], ['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display']]]);
      expect(layout.closed.materials).toEqual(layout.closed.assets);
    }
  });

  it('keep every work area of a version 2 layout and add the panels to each', async () => {
    const { defs } = await start();
    vi.resetModules();
    const old = dockDefaults(defs);
    const modeling = model.openPanel(model.defaultLayout(old, 'modeling'), 'assets');
    const uv = model.closePanel(model.defaultLayout(old, 'uv'), 'properties');
    storage.setItem('tessel.layout.v2', JSON.stringify({ version: 2, areas: { modeling, uv }, saved: { Mine: modeling }, current: 'Mine' }));
    const s = await start();
    s.showArea('modeling');
    let layout = s.useLayout.getState().layout;
    // The user had the assets open: the materials join them.
    expect(tabs(layout, 'left')).toEqual([[['assets', 'materials']]]);
    expect(tabs(layout, 'right')).toEqual([[['outliner'], ['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display']]]);
    s.showArea('uv');
    layout = s.useLayout.getState().layout;
    // Properties was closed in this area, so mesh and material are.
    expect(['properties', 'mesh', 'material'].map((id) => model.isPanelOpen(layout, id))).toEqual([false, false, false]);
    expect(Object.keys(layout.closed)).toEqual(expect.arrayContaining(['properties', 'mesh', 'material', 'materials']));
    // An area without an entry has the new default.
    s.showArea('paint');
    expect(tabs(s.useLayout.getState().layout, 'left')).toEqual([[['outliner'], ['materials', 'assets']]]);
    // Named layouts are fitted too.
    expect(s.useLayout.getState().current).toBe('Mine');
  });

  it('give the Animation and Render areas their own defaults, behind the arrangement the user keeps in the others', async () => {
    const changed = v1([v1Group('top', ['outliner'], 2), v1Group('mine', ['library'], 1), v1Group('bottom', ['properties', 'paint', 'pixel', 'display'], 3)], 300);
    delete (changed.closed as Record<string, unknown>).library;
    storage.setItem('tessel.layout', JSON.stringify({ version: 1, layout: changed, saved: {}, current: null }));
    storage.setItem('tessel.timeline.open', '0');
    const s = await start();
    const { useLayout } = s;
    const front = (id: string) => model.locatePanel(useLayout.getState().layout, id)?.group.active;
    // The user's layout, timeline closed as they had it.
    expect(model.isPanelOpen(useLayout.getState().layout, 'timeline')).toBe(false);
    s.showArea('animation');
    let layout = useLayout.getState().layout;
    expect(model.isPanelOpen(layout, 'timeline')).toBe(true);
    expect(layout.bottom.height).toBe(320);
    expect(front('animation-tools')).toBe('animation-tools');
    expect(tabs(layout, 'right')).toEqual([[['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display', 'animation-tools']]]);
    s.showArea('render');
    layout = useLayout.getState().layout;
    expect(front('render')).toBe('render');
    expect(model.isPanelOpen(layout, 'animation-tools')).toBe(false);
    // Switching away and back is not the user closing the timeline: modelling still has it closed, animation open.
    s.showArea('modeling');
    expect(model.isPanelOpen(useLayout.getState().layout, 'timeline')).toBe(false);
    expect(front('properties')).toBe('properties');
    s.showArea('animation');
    expect(model.isPanelOpen(useLayout.getState().layout, 'timeline')).toBe(true);
    // Nothing about the two new areas is stored until the user changes them.
    vi.advanceTimersByTime(300);
    expect(Object.keys(JSON.parse(storage.getItem('tessel.layout.v2')!).areas).sort()).toEqual(['display', 'modeling', 'paint', 'uv']);
  });

  it('has the render panel behind the others in modelling, in free documents only', async () => {
    const s = await start();
    const render = s.defs.find((d) => d.id === 'render')!;
    expect(s.useLayout.getState().layout.right.flatMap((c) => c.groups.map((g) => g.active))).toContain('properties');
    const { isShown, getPanel } = await import('./registry');
    expect(isShown(getPanel('render'), { format: 'free', workspace: 'render' })).toBe(true);
    expect(isShown(getPanel('render'), { format: 'minecraft_java', workspace: 'modeling' })).toBe(false);
    expect(render.areas?.render?.active).toBe(true);
  });

  it('read a stored version 2 text through parseStoredLayouts', async () => {
    const { parseStoredLayouts, useLayout } = await start();
    const layout = useLayout.getState().layout;
    const parsed = parseStoredLayouts({ version: 2, areas: { uv: layout }, saved: {}, current: null });
    expect(parsed?.areas.uv.known).toContain('materials');
  });
});
