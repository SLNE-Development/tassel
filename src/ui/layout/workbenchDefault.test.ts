import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { DockLayout, PanelDefaults } from './model';
import * as model from './model';

// The default layout of the workbench, with the panels as the app registers them.
const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {}, matchMedia: () => media });

let defs: PanelDefaults[];
let isShown: (typeof import('./registry'))['isShown'];
let getPanel: (typeof import('./registry'))['getPanel'];

beforeAll(async () => {
  const registry = await import('./registry');
  const panels = await import('./panels');
  panels.registerBuiltInPanels();
  defs = [...registry.getPanels()];
  isShown = registry.isShown;
  getPanel = registry.getPanel;
});

const groupOf = (layout: DockLayout, id: string) => model.locatePanel(layout, id)?.group.panels;
const sideOf = (layout: DockLayout, id: string) => model.locatePanel(layout, id)?.side ?? (layout.closed[id] ? 'closed' : 'unknown');

describe('the default layout', () => {
  it('has the scene over the materials and assets on the left and the properties as tabs on the right', () => {
    const layout = model.defaultLayout(defs);
    expect(layout.left.map((c) => c.groups.map((g) => g.panels))).toEqual([[['outliner'], ['materials', 'assets']]]);
    expect(layout.right.map((c) => c.groups.map((g) => g.panels))).toEqual([[['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display']]]);
    expect(layout.bottom.groups.map((g) => g.panels)).toEqual([['timeline']]);
    // The front tabs.
    expect(model.locatePanel(layout, 'materials')?.group.active).toBe('materials');
    expect(model.locatePanel(layout, 'properties')?.group.active).toBe('properties');
  });

  it('shows mesh and material wherever properties is shown, in free documents only', () => {
    const [properties, mesh, material, materials] = ['properties', 'mesh', 'material', 'materials'].map(getPanel);
    for (const workspace of ['modeling', 'uv'] as const) {
      const free = { format: 'free', workspace } as const;
      expect([properties, mesh, material, materials].map((p) => isShown(p, free))).toEqual([true, true, true, true]);
      const block = { format: 'minecraft_java', workspace } as const;
      expect([properties, mesh, material, materials].map((p) => isShown(p, block))).toEqual([true, false, false, false]);
    }
    // Where the paint and display panels take its place.
    expect([properties, mesh, material].map((p) => isShown(p, { format: 'free', workspace: 'paint' }))).toEqual([false, false, false]);
    expect([properties, mesh, material].map((p) => isShown(p, { format: 'minecraft_java', workspace: 'display' }))).toEqual([false, false, false]);
  });
});

/** The layout the dock PR's default produced: the panels as they were registered then. */
function dockDefaults(): PanelDefaults[] {
  const old = defs.filter((d) => !['mesh', 'material', 'materials', 'render'].includes(d.id));
  const sidebar = { side: 'right', column: 'sidebar', width: 272 } as const;
  return old.map((d) => {
    if (d.id === 'outliner') return { ...d, ...sidebar, group: 'top', weight: 2, order: 30 };
    if (['properties', 'paint', 'pixel', 'display'].includes(d.id)) return { ...d, ...sidebar, group: 'bottom', weight: 3 };
    if (d.id === 'assets') return { ...d, side: 'left', column: 'assets', group: 'assets', order: 22, width: 260, open: false };
    return d;
  });
}

describe('panels a stored layout does not know yet', () => {
  it('gain mesh and material as tabs of a layout of the dock default, materials beside assets', () => {
    // What a user of the dock default who changed something (a width, the front tab) has stored.
    const layout = model.reconcile(model.defaultLayout(dockDefaults()), defs);
    expect(layout.right.map((c) => c.groups.map((g) => g.panels))).toEqual([[['outliner'], ['properties', 'mesh', 'material', 'render', 'paint', 'pixel', 'display']]]);
    // Assets are closed in that layout, so the materials panel is, with the same place.
    expect(sideOf(layout, 'materials')).toBe('closed');
    expect(layout.closed.materials).toEqual(layout.closed.assets);
  });

  it('put materials into the group of assets when the user has them open', () => {
    let layout = model.defaultLayout(dockDefaults());
    layout = model.openPanel(layout, 'assets');
    const next = model.reconcile(layout, defs);
    expect(groupOf(next, 'assets')).toEqual(['assets', 'materials']);
  });

  it('keep mesh and material closed with a closed properties panel', () => {
    const layout = model.reconcile(model.closePanel(model.defaultLayout(dockDefaults()), 'properties'), defs);
    expect([sideOf(layout, 'properties'), sideOf(layout, 'mesh'), sideOf(layout, 'material')]).toEqual(['closed', 'closed', 'closed']);
  });

  it('leave a layout that knows the new panels alone', () => {
    const layout = model.defaultLayout(defs);
    expect(model.reconcile(layout, defs)).toEqual(layout);
  });
});
