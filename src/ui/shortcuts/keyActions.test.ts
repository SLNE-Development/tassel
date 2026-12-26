import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { press } from './testKit';

// The UI modules read `window` while loading; tests run in node.
vi.stubGlobal('window', { innerWidth: 1000, innerHeight: 800, addEventListener: () => {} });

// The actions that replaced fixed keys: Escape of the scene tools, the zoom steps of the UV view and the timeline.
// (The pixel editor's Escape, zoom and fit are in pixel/pixelActions.test.ts, the holds in holds.test.ts.)

const idle = { focusVisible: false, modalOpen: false, paletteOpen: false, hasTextSelection: false };
const field = (inside: boolean) => ({ tagName: 'INPUT', closest: (selector: string) => (selector.includes('input') || (inside && selector.includes('data-scene-tool-panel')) ? {} : null) });
const escape = { key: 'Escape', ctrlKey: false, metaKey: false, altKey: false };

let kit: {
  actions: typeof import('../actions');
  keymap: typeof import('../keymap');
  shortcuts: typeof import('../useShortcuts');
  scene: typeof import('../scene/sceneUi');
  uv: typeof import('../uv/uvStore');
  playback: typeof import('../../app/playback');
  timeline: typeof import('../timeline/timelineActions');
  useApp: (typeof import('../../app/store'))['useApp'];
  createAppState: (typeof import('../../core/state'))['createAppState'];
};

beforeAll(async () => {
  kit = {
    actions: await import('../actions'),
    keymap: await import('../keymap'),
    shortcuts: await import('../useShortcuts'),
    scene: await import('../scene/sceneUi'),
    uv: await import('../uv/uvStore'),
    playback: await import('../../app/playback'),
    timeline: await import('../timeline/timelineActions'),
    useApp: (await import('../../app/store')).useApp,
    createAppState: (await import('../../core/state')).createAppState,
  };
  await import('./bindables');
}, 60_000);

function situation(workspace: 'modeling' | 'uv' | 'paint', format: 'free' | 'minecraft_java' = 'free') {
  const app = kit.createAppState();
  const doc = app.docs[app.activeDocId];
  kit.useApp.setState({ ...app, workspace, docs: { [doc.id]: { ...doc, state: { ...doc.state, ...(format === 'free' ? {} : { format }) } } } }, true);
}

let afterUv = () => {};
afterEach(() => {
  afterUv();
  afterUv = () => {};
});

beforeEach(() => {
  kit.keymap.resetKeymap();
  kit.scene.useSceneUi.setState({ tool: null });
  situation('modeling');
});

describe('scene_tool.cancel', () => {
  it('is Escape while a scene tool is on, and nothing while none is', () => {
    expect(kit.actions.matchShortcut(press('Escape'))).toBeUndefined();
    kit.scene.useSceneUi.setState({ tool: 'brush' });
    expect(kit.actions.matchShortcut(press('Escape'))?.id).toBe('scene_tool.cancel');
  });

  it('is Escape with any modifier held too', () => {
    kit.scene.useSceneUi.setState({ tool: 'brush' });
    for (const mods of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }]) {
      expect(kit.actions.matchShortcut(press('Escape', mods))?.id, JSON.stringify(mods)).toBe('scene_tool.cancel');
    }
    // Only the Escape key: a user key on another key is exact.
    kit.keymap.setActionKeys('scene_tool.cancel', ['Q']);
    expect(kit.actions.matchShortcut(press('Q', { shiftKey: true }))).toBeUndefined();
  });

  it('shows a user Shift+Escape on another scene-tool action as a conflict, since this one takes it', async () => {
    const { clashesOf } = await import('./conflicts');
    kit.keymap.setActionKeys('instances.brush', ['Shift+Escape']);
    const clashes = clashesOf(kit.actions.actions, kit.keymap.useKeymap.getState().overrides);
    expect(clashes.get('scene_tool.cancel')?.conflicts.concat(clashes.get('scene_tool.cancel')?.also ?? [])).toContain('instances.brush');
    // Not Escape itself with other keys: an unrelated key is no clash.
    kit.keymap.setActionKeys('instances.brush', ['Shift+Q']);
    expect(clashesOf(kit.actions.actions, kit.keymap.useKeymap.getState().overrides).get('scene_tool.cancel')?.conflicts ?? []).not.toContain('instances.brush');
  });

  it('leaves the tool', async () => {
    kit.scene.useSceneUi.setState({ tool: 'lasso' });
    await kit.actions.runAction('scene_tool.cancel');
    expect(kit.scene.useSceneUi.getState().tool).toBeNull();
  });

  it('works in the scene tool context of the shortcut list and can be given another key', () => {
    expect(kit.actions.getAction('scene_tool.cancel').keys).toEqual(['Escape']);
    kit.scene.useSceneUi.setState({ tool: 'area' });
    kit.keymap.setActionKeys('scene_tool.cancel', ['Q']);
    expect(kit.actions.matchShortcut(press('Escape'))).toBeUndefined();
    expect(kit.actions.matchShortcut(press('Q'))?.id).toBe('scene_tool.cancel');
  });

  it('is run while a field of the tool\'s own panel has the focus, and not for other fields', () => {
    const action = kit.actions.getAction('scene_tool.cancel');
    expect(kit.shortcuts.shortcutBlocked(action, escape, field(true), idle)).toBe(false);
    // The name field of the properties panel keeps its own Escape.
    expect(kit.shortcuts.shortcutBlocked(action, escape, field(false), idle)).toBe(true);
    // Only Escape: typing in the panel's field is typing.
    expect(kit.shortcuts.shortcutBlocked({ ...action, id: 'x' }, { ...escape, key: 'a' }, field(true), idle)).toBe(true);
    expect(kit.shortcuts.shortcutBlocked(action, { ...escape, key: 'q' }, field(true), idle)).toBe(true);
    // A dialog still keeps the key.
    expect(kit.shortcuts.shortcutBlocked(action, escape, field(true), { ...idle, modalOpen: true })).toBe(true);
  });
});

describe('uv.zoom_in and uv.zoom_out', () => {
  it('are offered only where the UV view is on screen', () => {
    situation('uv');
    expect(kit.actions.matchShortcut({ ...press('+'), code: 'Equal' })).toBeUndefined();
    const unmount = kit.uv.mountUvView();
    expect(kit.actions.matchShortcut({ ...press('+'), code: 'Equal' })?.id).toBe('uv.zoom_in');
    unmount();
    expect(kit.actions.matchShortcut({ ...press('+'), code: 'Equal' })).toBeUndefined();
  });

  it('are + and - (also on the numeric pad) in the UV work area of a free document, and free elsewhere', () => {
    const unmount = kit.uv.mountUvView();
    afterUv = unmount;
    situation('uv');
    for (const [key, code, id] of [
      ['+', 'Equal', 'uv.zoom_in'],
      ['+', 'NumpadAdd', 'uv.zoom_in'],
      ['-', 'Minus', 'uv.zoom_out'],
      ['-', 'NumpadSubtract', 'uv.zoom_out'],
    ] as const) {
      expect(kit.actions.matchShortcut({ ...press(key), code })?.id, `${key} ${code}`).toBe(id);
    }
    situation('modeling');
    expect(kit.actions.matchShortcut({ ...press('+'), code: 'Equal' })).toBeUndefined();
  });

  it('ask the view for one step each', async () => {
    afterUv = kit.uv.mountUvView();
    situation('uv');
    const before = kit.uv.useUvUi.getState().zoomRequests;
    await kit.actions.runAction('uv.zoom_in');
    const after = kit.uv.useUvUi.getState().zoomRequests;
    expect(after).toEqual({ count: before.count + 1, direction: 1 });
    await kit.actions.runAction('uv.zoom_out');
    expect(kit.uv.useUvUi.getState().zoomRequests).toEqual({ count: before.count + 2, direction: -1 });
  });

  it('are not offered in the other work areas', () => {
    situation('modeling');
    expect(kit.actions.getAction('uv.zoom_in').available?.()).toBe(false);
  });
});

describe('timeline.zoom_in, timeline.zoom_out and timeline.fit', () => {
  const ids = ['timeline.zoom_in', 'timeline.zoom_out', 'timeline.fit'];

  it('have no default key (the keys that fit are taken) and can be given one', () => {
    for (const id of ids) expect(kit.actions.getAction(id).keys, id).toBeUndefined();
    kit.playback.usePlayback.setState({ timelineOpen: true });
    kit.keymap.setActionKeys('timeline.zoom_in', ['Test1']);
    expect(kit.actions.matchShortcut(press('Test1'))?.id).toBe('timeline.zoom_in');
  });

  it('ask the timeline for a step or the whole animation, while the timeline is open', async () => {
    kit.playback.usePlayback.setState({ timelineOpen: true });
    const start = kit.timeline.useTimeline.getState().zoomRequest.count;
    for (const [i, id] of ids.entries()) {
      await kit.actions.runAction(id);
      expect(kit.timeline.useTimeline.getState().zoomRequest, id).toEqual({ count: start + i + 1, kind: (['in', 'out', 'fit'] as const)[i] });
    }
    kit.playback.usePlayback.setState({ timelineOpen: false });
    for (const id of ids) expect(kit.actions.getAction(id).available?.(), id).toBe(false);
  });
});
