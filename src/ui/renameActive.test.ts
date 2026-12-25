import { beforeAll, describe, expect, it, vi } from 'vitest';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

describe('F2 (edit.rename)', () => {
  let actions: typeof import('./actions').actions;
  let execute: typeof import('../app/store').execute;
  let useUi: typeof import('./uiStore').useUi;
  let useOutliner: typeof import('./outlinerState').useOutliner;
  let setCollapsed: typeof import('./outlinerState').setCollapsed;

  beforeAll(async () => {
    ({ actions } = await import('./actions'));
    ({ execute } = await import('../app/store'));
    ({ useUi } = await import('./uiStore'));
    ({ useOutliner, setCollapsed } = await import('./outlinerState'));
  });

  it('opens the groups around the object so that its row exists', async () => {
    const outer = ((await execute('group.create', { ids: [], name: 'Outer' })) as { id: string }).id;
    const inner = ((await execute('group.create', { ids: [], name: 'Inner', parentId: outer })) as { id: string }).id;
    const obj = ((await execute('scene.add_primitive', { type: 'plane', name: 'Plate', groupId: inner })) as { id: string }).id;
    await execute('scene.select', { ids: [obj] });
    setCollapsed(outer, true);
    setCollapsed(inner, true);

    actions.find((a) => a.id === 'edit.rename')!.run();

    expect(useUi.getState().renamingId).toBe(obj);
    expect(useOutliner.getState().collapsed[outer]).toBeFalsy();
    expect(useOutliner.getState().collapsed[inner]).toBeFalsy();
  });

  it('does not start a rename for an object the outliner filter hides', async () => {
    const { useSceneUi } = await import('./scene/sceneUi');
    const obj = ((await execute('scene.add_primitive', { type: 'plane', name: 'Hidden Thing' })) as { id: string }).id;
    await execute('scene.select', { ids: [obj] });
    const rename = actions.find((a) => a.id === 'edit.rename')!;

    useUi.setState({ renamingId: null });
    useSceneUi.setState({ outlinerFilter: 'zzz-no-match' });
    rename.run();
    expect(useUi.getState().renamingId).toBeNull();

    useSceneUi.setState({ outlinerFilter: 'hidden' });
    rename.run();
    expect(useUi.getState().renamingId).toBe(obj);
    useSceneUi.setState({ outlinerFilter: '' });
  });
});
