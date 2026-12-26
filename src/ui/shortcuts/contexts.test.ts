import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

let mod: typeof import('./contexts');
let sceneUi: typeof import('../scene/sceneUi');
let uiStore: typeof import('../uiStore');
let store: typeof import('../../app/store');
let createAppState: (typeof import('../../core/state'))['createAppState'];

beforeAll(async () => {
  mod = await import('./contexts');
  sceneUi = await import('../scene/sceneUi');
  uiStore = await import('../uiStore');
  store = await import('../../app/store');
  ({ createAppState } = await import('../../core/state'));
}, 60_000);

describe('the ranks of the contexts', () => {
  it('are whole numbers, so that the bands of `bindingScore` (rank x 4, plus 2 for a user key, plus 1 for a work area) never touch', () => {
    for (const [id, context] of Object.entries(mod.contexts)) expect(Number.isInteger(context.rank), id).toBe(true);
  });

  it('keep the order pixel > knife and slide > scene tool > edit > object > work areas > everywhere', () => {
    const r = mod.contexts;
    expect([r.pixel.rank, r.mesh_tool.rank, r.scene_tool.rank, r.edit.rank, r.object.rank, r.paint.rank, r.everywhere.rank]).toEqual([...new Set([r.pixel.rank, r.mesh_tool.rank, r.scene_tool.rank, r.edit.rank, r.object.rank, r.paint.rank, r.everywhere.rank])].sort((a, b) => b - a));
    expect(r.uv.rank).toBe(r.paint.rank);
    expect(r.display.rank).toBe(r.paint.rank);
  });

  it('let the strongest default of a stronger context beat a key the user gave to a weaker one, across all of them', () => {
    // Every context made active in turn; the score of a user key on it is below the plain default of the next one up.
    store.useApp.setState({ ...createAppState(), workspace: 'paint' }, true);
    const app = store.useApp.getState();
    const doc = app.docs[app.activeDocId];
    store.useApp.setState({ ...app, docs: { ...app.docs, [doc.id]: { ...doc, state: { ...doc.state, format: 'minecraft_java' } } } }, true);
    sceneUi.useSceneUi.setState({ tool: 'brush' });
    uiStore.useUi.setState({ knife: {} as never });
    const active = (Object.keys(mod.contexts) as (keyof typeof mod.contexts)[]).filter((id) => mod.contexts[id].active());
    expect(active).toEqual(expect.arrayContaining(['pixel', 'mesh_tool', 'scene_tool', 'object', 'paint', 'everywhere']));
    const classes = ['pixel', 'mesh_tool', 'scene_tool', 'object', 'paint'] as const;
    for (let i = 0; i + 1 < classes.length; i++) {
      const higher = mod.bindingScore([classes[i]], false);
      const lower = mod.bindingScore([classes[i + 1]], true);
      expect(higher, `${classes[i]} default vs ${classes[i + 1]} user key`).toBeGreaterThan(lower);
    }
    // Among equals a user key beats a default.
    expect(mod.bindingScore(['paint'], true)).toBeGreaterThan(mod.bindingScore(['paint'], false));
    uiStore.useUi.setState({ knife: null });
    sceneUi.useSceneUi.setState({ tool: null });
  });
});
